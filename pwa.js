/* Install prompt, background checks and messages from the service worker. */

const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);

let deferredInstall = null;

const refreshInstallUi = () => {
  const canInstall = Boolean(deferredInstall) && !isStandalone();
  document.querySelectorAll('[data-install]').forEach((b) => { b.hidden = !canInstall; });
  const note = document.querySelector('#install-note');
  if (!note) return;
  if (isStandalone()) note.textContent = 'The app is installed on this device.';
  else if (deferredInstall) note.textContent = 'Install it for a full-screen app with its own icon.';
  else if (isIos) note.textContent = 'On iPhone or iPad: tap Share, then "Add to Home Screen".';
  else note.textContent = 'Use your browser menu and choose "Install app" or "Add to Home screen".';
};

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstall = event;
  refreshInstallUi();
});
window.addEventListener('appinstalled', () => { deferredInstall = null; refreshInstallUi(); });

document.addEventListener('click', async (event) => {
  if (!event.target.closest('[data-install]') || !deferredInstall) return;
  deferredInstall.prompt();
  await deferredInstall.userChoice;
  deferredInstall = null;
  refreshInstallUi();
});

refreshInstallUi();

// Ask the browser not to delete saved tasks when storage is low.
if (navigator.storage && navigator.storage.persist) navigator.storage.persist();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'RING') startRing(event.data.title);
  });

  navigator.serviceWorker.ready.then(async (registration) => {
    // Lets an installed app wake up now and then to check for due tasks.
    if (!('periodicSync' in registration)) return;
    try {
      const status = await navigator.permissions.query({ name: 'periodic-background-sync' });
      if (status.state === 'granted') {
        await registration.periodicSync.register('check-alarms', { minInterval: 15 * 60 * 1000 });
      }
    } catch { /* not supported */ }
  });
}
