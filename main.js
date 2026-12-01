/* --------------------------------------------------------------------------
   StudyPlanner data helpers
   -------------------------------------------------------------------------- */

const STORAGE_KEY = 'studyplanner-tasks';
const ALARM_KEY = 'studyplanner-alarmed';

const makeId = () => `${Date.now()}-${Math.random().toString(16).slice(2)}`;

// Local date (YYYY-MM-DD). toISOString() uses UTC, which gives the wrong day
// for part of the day in time zones such as Kigali (UTC+2).
const getToday = () => {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
};

const getDateLabel = (dateValue) =>
  new Date(`${dateValue}T12:00:00`).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });

const isMissed = (task) =>
  !task.done && new Date(`${task.date}T${task.time}`) < new Date();

const getStatus = (task) => {
  if (task.done) return 'completed';
  if (isMissed(task)) return 'missed';
  return 'pending';
};

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);

/* --------------------------------------------------------------------------
   Browser storage: the app starts empty, everything comes from the user
   -------------------------------------------------------------------------- */

const loadJson = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
};

let tasks = loadJson(STORAGE_KEY, []);
let alarmedTasks = loadJson(ALARM_KEY, {});

const saveData = () => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks));
    localStorage.setItem(ALARM_KEY, JSON.stringify(alarmedTasks));
  } catch {
    /* storage can be full or blocked; the app still works for this session */
  }
  // Copy for the service worker, so reminders can fire when the app is closed.
  mirrorToWorker(tasks, alarmedTasks);
};

/* --------------------------------------------------------------------------
   DOM references and small UI helpers
   -------------------------------------------------------------------------- */

const elements = {
  app: document.querySelector('.app'),
  themeColor: document.querySelector('meta[name="theme-color"]'),
  currentDate: document.querySelector('#current-date'),
  heroEyebrow: document.querySelector('#hero-eyebrow'),
  heroTitle: document.querySelector('#hero-title'),
  heroText: document.querySelector('#hero-text'),
  progressCount: document.querySelector('#progress-count'),
  progressFill: document.querySelector('#progress-fill'),
  todayList: document.querySelector('#today-list'),
  historyList: document.querySelector('#history-list'),
  stats: document.querySelector('#stats'),
  noticeList: document.querySelector('#notice-list'),
  noticeStatus: document.querySelector('#notice-status'),
  badge: document.querySelector('#badge'),
  notices: document.querySelector('#notices'),
  toast: document.querySelector('#toast'),
  form: document.querySelector('#task-form'),
  dateInput: document.querySelector('#date'),
  clearHistory: document.querySelector('#clear-history'),
};

let toastTimer;
const showToast = (message) => {
  elements.toast.textContent = message;
  elements.toast.classList.add('show');

  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    elements.toast.classList.remove('show');
  }, 2800);
};

const setTodayFormDate = () => {
  elements.dateInput.value = getToday();
};

/* --------------------------------------------------------------------------
   Dynamic appearance: colors and messages follow the user's data
   -------------------------------------------------------------------------- */

const MOODS = {
  empty: {
    color: '#8a82f2',
    eyebrow: 'Stay consistent, plan better and become the best achiever😊',
    title: 'Plan your task for today.',
    text: 'Add your tasks for today.',
  },
  start: {
    color: '#5b50e8',
    eyebrow: 'Stay consistent, plan better and become the best achiever😊',
    title: 'Good accomplishment day.',
    text: 'Here is what needs your attention today.',
  },
  mid: {
    color: '#917e4c',
    eyebrow: 'Keep the going!',
    title: 'Halfway there!',
    text: 'You are making real progress. Keep going.',
  },
  done: {
    color: '#1fa971',
    eyebrow: 'Task Accomplished, keep it up!😊',
    title: 'All done for today!',
    text: 'Every task is complete. Great work.',
  },
  alert: {
    color: '#e5484d',
    eyebrow: 'Needs attention',
    title: 'Some tasks were missed.',
    text: 'Finish them or delete them to get back on track.',
  },
};

const applyMood = (todayTasks, percentage) => {
  let mood = 'start';

  if (!todayTasks.length) mood = 'empty';
  else if (todayTasks.some(isMissed)) mood = 'alert';
  else if (percentage === 100) mood = 'done';
  else if (percentage >= 50) mood = 'mid';

  const details = MOODS[mood];
  elements.app.dataset.mood = mood;
  elements.heroEyebrow.textContent = details.eyebrow;
  elements.heroTitle.textContent = details.title;
  elements.heroText.textContent = details.text;
  if (elements.themeColor) elements.themeColor.content = details.color;
};

/* --------------------------------------------------------------------------
   Rendering: Today dashboard
   -------------------------------------------------------------------------- */

const taskCard = (task) => `
  <article class="task-card ${task.done ? 'done' : ''}">
    <input
      class="check"
      type="checkbox"
      data-id="${task.id}"
      ${task.done ? 'checked' : ''}
      aria-label="Mark ${escapeHtml(task.title)} complete"
    />
    <div class="task-main">
      <div class="task-title">${escapeHtml(task.title)}</div>
      <div class="task-meta">
        <span>${escapeHtml(task.sub_task)}</span>
        <span>Alarm: ${escapeHtml(task.time)}</span>
      </div>
    </div>
    <span class="priority ${escapeHtml(task.priority.toLowerCase())}">${escapeHtml(task.priority)}</span>
    <button class="del-btn" type="button" data-delete="${task.id}"
      aria-label="Delete ${escapeHtml(task.title)}">&times;</button>
  </article>
`;

const renderToday = () => {
  const todayTasks = tasks
    .filter((task) => task.date === getToday())
    .sort((first, second) => first.time.localeCompare(second.time));

  const completedCount = todayTasks.filter((task) => task.done).length;
  const percentage = todayTasks.length
    ? Math.round((completedCount / todayTasks.length) * 100)
    : 0;

  elements.currentDate.textContent = new Date().toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });

  elements.progressCount.textContent =
    `${completedCount} of ${todayTasks.length} Tasks Completed (${percentage}%)`;

  elements.progressFill.style.width = `${percentage}%`;

  elements.todayList.innerHTML = todayTasks.length
    ? todayTasks.map(taskCard).join('')
    : '<div class="empty">No tasks for today. Add one to make your plan.</div>';

  applyMood(todayTasks, percentage);
};

/* --------------------------------------------------------------------------
   Rendering: History, status, and notifications
   -------------------------------------------------------------------------- */

const renderHistory = () => {
  const orderedTasks = [...tasks].sort(
    (first, second) => second.createdAt - first.createdAt,
  );

  elements.historyList.innerHTML = orderedTasks.length
    ? orderedTasks.map((task) => `
      <div class="history-row">
        <div>
          <strong>${escapeHtml(task.title)}</strong>
          <small>${escapeHtml(task.sub_task)} · ${getDateLabel(task.date)} at ${escapeHtml(task.time)}</small>
        </div>
        <div class="row-end">
          <span class="status-pill ${getStatus(task)}">${getStatus(task)}</span>
          <button class="del-btn" type="button" data-delete="${task.id}"
            aria-label="Delete ${escapeHtml(task.title)}">&times;</button>
        </div>
      </div>
    `).join('')
    : '<div class="empty">Your history appear here.</div>';

  elements.clearHistory.disabled = !tasks.length;

  const counts = { completed: 0, pending: 0, missed: 0 };
  tasks.forEach((task) => {
    counts[getStatus(task)] += 1;
  });

  elements.stats.innerHTML = Object.entries(counts).map(([status, count]) => `
    <div class="stat">
      <strong>${count}</strong>
      <span>${status[0].toUpperCase()}${status.slice(1)} tasks</span>
    </div>
  `).join('');
};

const notificationStatusText = () => {
  if (!('Notification' in window)) return 'This browser does not support notifications.';
  if (Notification.permission === 'granted') return 'notifications are on for this device.';
  if (Notification.permission === 'denied') {
    return 'Notifications are blocked. Allow notifications in your browser site settings.';
  }
  return 'Tap "Enable notifications" to get task reminders.';
};

const renderNotifications = () => {
  const missedTasks = tasks.filter(isMissed);

  elements.badge.textContent = missedTasks.length;
  elements.badge.style.display = missedTasks.length ? 'grid' : 'none';
  elements.noticeStatus.textContent = notificationStatusText();

  elements.noticeList.innerHTML = missedTasks.length
    ? missedTasks.map((task) => `
      <div class="notice-item">
        <strong>${escapeHtml(task.title)}</strong>
        <span>Missed ${getDateLabel(task.date)} at ${escapeHtml(task.time)}.</span>
      </div>
    `).join('')
    : '<div class="notice-item"><span>You stuck to plan. Nice work.</span></div>';
};

const renderAll = () => {
  renderToday();
  renderHistory();
  renderNotifications();
  saveData();
};

/* --------------------------------------------------------------------------
   Navigation and user actions
   -------------------------------------------------------------------------- */

const switchView = (viewName) => {
  document.querySelectorAll('.view').forEach((view) => {
    view.classList.toggle('active', view.id === viewName);
  });

  document.querySelectorAll('[data-view]').forEach((button) => {
    button.classList.toggle('active', button.dataset.view === viewName);
  });

  if (viewName !== 'new') renderAll();
  window.scrollTo({ top: 0, behavior: 'smooth' });
};

const deleteTask = (id) => {
  const task = tasks.find((item) => item.id === id);
  if (!task) return;

  tasks = tasks.filter((item) => item.id !== id);
  Object.keys(alarmedTasks).forEach((key) => {
    if (key.startsWith(`${id}-`)) delete alarmedTasks[key];
  });

  showToast('Task deleted successfully.');
  renderAll();
};

const clearHistory = () => {
  if (!tasks.length) return;
  if (!window.confirm('do you want to delete all tasks and history? This cannot be undone.')) return;

  tasks = [];
  alarmedTasks = {};
  showToast('History cleared successfully.');
  renderAll();
};

document.addEventListener('click', (event) => {
  const navigationButton = event.target.closest('[data-view]');
  const checkbox = event.target.closest('.check');
  const deleteButton = event.target.closest('[data-delete]');

  if (navigationButton) {
    switchView(navigationButton.dataset.view);
  }

  if (event.target.closest('#bell')) {
    elements.notices.classList.toggle('open');
    renderNotifications();
  }

  if (event.target.closest('#enable-notifications')) {
    requestNotificationPermission();
  }

  if (event.target.closest('#test-notification')) {
    sendTestNotification();
  }

  if (event.target.closest('#clear-history')) {
    clearHistory();
  }

  if (deleteButton) {
    deleteTask(deleteButton.dataset.delete);
  }

  if (checkbox) {
    const task = tasks.find((item) => item.id === checkbox.dataset.id);

    if (task) {
      task.done = checkbox.checked;
      showToast(task.done ? 'Task completed. Great work!' : 'Task moved back to today.');
      renderAll();
    }
  }
});

elements.form.addEventListener('submit', (event) => {
  event.preventDefault();

  const formData = new FormData(elements.form);
  const date = formData.get('date');

  tasks.push({
    id: makeId(),
    title: formData.get('title').trim(),
    sub_task: formData.get('sub_task').trim(),
    priority: formData.get('priority'),
    date,
    time: formData.get('time'),
    notes: formData.get('notes').trim(),
    done: false,
    createdAt: Date.now(),
  });

  elements.form.reset();
  setTodayFormDate();

  showToast(
    date === getToday()
      ? 'New task added.'
      : `Task saved for ${getDateLabel(date)}. See it in History & Status.`,
  );

  // Ask for notification permission the first time the user saves a task.
  if ('Notification' in window && Notification.permission === 'default') {
    requestNotificationPermission();
  }

  switchView('today');
});

/* --------------------------------------------------------------------------
   Notifications and task alarm (phone and computer)
   -------------------------------------------------------------------------- */

let swRegistration = null;

// A service worker is required for notifications on Android Chrome.
// It needs HTTPS (or localhost) to work.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('sw.js')
    .then((registration) => {
      swRegistration = registration;
    })
    .catch(() => {
      swRegistration = null;
    });
}

async function requestNotificationPermission() {
  if (!('Notification' in window)) {
    showToast('This browser does not support notifications.');
    return;
  }

  if (Notification.permission === 'default') {
    await Notification.requestPermission();
  }

  renderNotifications();

  if (Notification.permission === 'granted') {
    showToast('Notifications enabled.');
  } else if (Notification.permission === 'denied') {
    showToast('Notifications are blocked in your browser settings.');
  }
}

const showSystemNotification = async (title, body, tag) => {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;

  const options = notificationOptions(body, tag);

  try {
    const registration = swRegistration || (await navigator.serviceWorker?.getRegistration());
    if (registration) {
      await registration.showNotification(title, options);
      return;
    }
    new Notification(title, options);
  } catch {
    /* some browsers refuse; the in-app toast and sound still run */
  }
};

const sendTestNotification = async () => {
  if (Notification.permission !== 'granted') {
    await requestNotificationPermission();
    if (Notification.permission !== 'granted') return;
  }
  playAlarm('Test alarm');
  showSystemNotification('Task Planner', 'Notifications are working.', 'studyplanner-test');
};

// Plays the ring chosen in "Alarm & Settings" (see ring.js).
function playAlarm(label) {
  startRing(label);
}

// An alarm still fires if the page was asleep for up to 5 minutes
// (phones slow down timers in background tabs).
const ALARM_WINDOW_MS = 5 * 60 * 1000;

const checkAlarms = () => {
  const now = new Date();

  tasks.forEach((task) => {
    const alarmKey = `${task.id}-${task.date}-${task.time}`;
    const alarmTime = new Date(`${task.date}T${task.time}`);
    const isDue = now >= alarmTime && now < new Date(alarmTime.getTime() + ALARM_WINDOW_MS);

    if (!task.done && !alarmedTasks[alarmKey] && isDue) {
      alarmedTasks[alarmKey] = true;
      playAlarm(task.title);
      showToast(`Study time: ${task.title}`);
      showSystemNotification('Task reminder', `Time to start: ${task.title}`, alarmKey);
    }
  });

  // Re-render so statuses (pending -> missed), the badge, the progress
  // bar and the colors stay up to date as time passes.
  renderAll();
};

/* --------------------------------------------------------------------------
   Start the app
   -------------------------------------------------------------------------- */

setTodayFormDate();
renderAll();
// The service worker may already have rung a task while the app was closed,
// so merge its list before checking.
const refreshAlarmed = async () => {
  const fromWorker = await idbGet('alarmed');
  if (fromWorker) alarmedTasks = { ...fromWorker, ...alarmedTasks };
};
const checkAlarmsSafely = () => refreshAlarmed().then(checkAlarms);

checkAlarmsSafely();
window.setInterval(checkAlarmsSafely, 15000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    setTodayFormDate();
    checkAlarmsSafely();
  }
});
