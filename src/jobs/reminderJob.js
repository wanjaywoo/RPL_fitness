// src/jobs/reminderJob.js
// Penjadwal notifikasi pengingat harian menggunakan node-cron dan web-push (BR-07)

const cron = require('node-cron');
const webpush = require('web-push');
const reminderService = require('../services/reminderService');
const userRepository = require('../repositories/userRepository');
const checkinRepository = require('../repositories/checkinRepository');
const goalRepository = require('../repositories/goalRepository');
const { getLocalDateString, getDayOfWeek } = require('../utils/time');

// Penyimpanan langganan Web Push & preferensi jam pengingat per userId
const pushSubscriptions = new Map();
const reminderPreferences = new Map();

function ensureVapidConfigured() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    webpush.setVapidDetails(
      process.env.VAPID_EMAIL || 'mailto:admin@fitstreak.local',
      process.env.VAPID_PUBLIC_KEY,
      process.env.VAPID_PRIVATE_KEY
    );
    return true;
  }
  return false;
}

ensureVapidConfigured();

function getVapidPublicKey() {
  return process.env.VAPID_PUBLIC_KEY || null;
}

function savePushSubscription(userId, subscription) {
  if (userId && subscription) {
    pushSubscriptions.set(Number(userId), subscription);
  }
}

function getPushSubscription(userId) {
  return pushSubscriptions.get(Number(userId)) || null;
}

function saveReminderPreference(userId, pref) {
  if (!userId || !pref) return;
  const existing = reminderPreferences.get(Number(userId)) || {};
  reminderPreferences.set(Number(userId), {
    ...existing,
    reminderHour: pref.reminderHour || existing.reminderHour || '19:00',
    timeZone: pref.timeZone || existing.timeZone || 'Asia/Jakarta',
    activeDays: Array.isArray(pref.activeDays) ? pref.activeDays : (existing.activeDays || [1, 2, 4, 5]),
    isEnabled: pref.isEnabled !== undefined ? Boolean(pref.isEnabled) : (existing.isEnabled !== false),
    lastSentDate: pref.lastSentDate !== undefined ? pref.lastSentDate : existing.lastSentDate
  });
}

function getReminderPreference(userId) {
  return reminderPreferences.get(Number(userId)) || null;
}

function getCurrentHHMMInTimeZone(now, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timeZone || 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(now);
  const map = {};
  parts.forEach(p => { map[p.type] = p.value; });
  const h = map.hour === '24' ? '00' : map.hour;
  return `${h}:${map.minute}`;
}

/**
 * Mengevaluasi pengiriman Web Push per menit untuk pengguna yang sudah subscribe,
 * agar notifikasi tetap masuk meski tab FitStreak ditutup (selama Service Worker/Chrome aktif).
 */
async function runMinutePushReminders({
  usersRepo = userRepository,
  checkinsRepo = checkinRepository,
  now = new Date()
} = {}) {
  if (!ensureVapidConfigured()) return { sent: 0 };

  let sent = 0;
  for (const [userId, sub] of pushSubscriptions.entries()) {
    const pref = reminderPreferences.get(userId) || {
      reminderHour: '19:00',
      timeZone: 'Asia/Jakarta',
      activeDays: [1, 2, 4, 5],
      isEnabled: true
    };
    if (!pref.isEnabled) continue;

    const tz = pref.timeZone || 'Asia/Jakarta';
    const localDate = getLocalDateString(now, tz);
    const dayOfWeek = getDayOfWeek(localDate, tz);
    const currentHHMM = getCurrentHHMMInTimeZone(now, tz);

    if (!pref.activeDays.includes(dayOfWeek)) continue;
    if (currentHHMM !== pref.reminderHour) continue;
    if (pref.lastSentDate === localDate) continue;

    const hasCheckedIn = checkinsRepo.hasCheckinOnDate(userId, localDate);
    if (hasCheckedIn) {
      saveReminderPreference(userId, { lastSentDate: localDate });
      continue;
    }

    const user = usersRepo.findById ? usersRepo.findById(userId) : null;
    const userName = user ? user.name : 'Sobat FitStreak';
    const payload = {
      title: `FitStreak · Waktunya Latihan (${pref.reminderHour})`,
      body: `Halo ${userName}, jadwal latihanmu sudah tiba! Ayo check-in hari ini supaya streak tidak putus.`,
      url: '/#/checkin'
    };

    try {
      await webpush.sendNotification(sub, JSON.stringify(payload));
      saveReminderPreference(userId, { lastSentDate: localDate });
      sent += 1;
      console.log(`[WebPush Terjadwal] Terkirim ke user ${userId} pukul ${pref.reminderHour} (${tz})`);
    } catch (err) {
      console.error(`[WebPush Terjadwal] Gagal ke user ${userId}:`, err.message);
    }
  }
  return { sent };
}

async function sendPushToUser(userId, payload) {
  if (!ensureVapidConfigured()) return { sent: false, reason: 'VAPID_NOT_CONFIGURED' };
  const sub = getPushSubscription(userId);
  if (!sub) return { sent: false, reason: 'NO_SUBSCRIPTION' };

  await webpush.sendNotification(sub, JSON.stringify(payload));
  return { sent: true };
}

// Notifier bawaan menggunakan web-push
const defaultWebPushNotifier = {
  async sendNotification(user, payload) {
    const rawSub = user.push_subscription || getPushSubscription(user.id);
    if (rawSub && ensureVapidConfigured()) {
      try {
        const sub = typeof rawSub === 'string' ? JSON.parse(rawSub) : rawSub;
        await webpush.sendNotification(sub, JSON.stringify(payload));
      } catch (err) {
        console.error(`[WebPush] Gagal mengirim ke user ${user.id}:`, err.message);
      }
    } else {
      // Log simulasi jika pengguna belum subscribe push notification browser
      console.log(`[Pengingat Terkirim ke User ${user.id} (${user.name})]: ${payload.title} - ${payload.body}`);
    }
  }
};

let scheduledTask = null;

/**
 * Menjalankan evaluasi pengingat satu kali (dapat dipanggil manual atau saat cron berdetik)
 */
async function runReminderOnce({
  usersRepo = userRepository,
  checkinsRepo = checkinRepository,
  goalsRepo = goalRepository,
  notifier = defaultWebPushNotifier,
  now = new Date()
} = {}) {
  const users = usersRepo.listAllNonSensitive ? usersRepo.listAllNonSensitive() : [];
  const localDate = getLocalDateString(now, 'Asia/Jakarta');
  const dayOfWeek = getDayOfWeek(localDate, 'Asia/Jakarta');
  const currentHour = now.getHours();

  return reminderService.processDailyReminders({
    users,
    checkinRepository: checkinsRepo,
    goalRepository: goalsRepo,
    notifier,
    localDate,
    dayOfWeek,
    currentHour
  });
}

/**
 * Memulai penjadwal cron setiap menit untuk Web Push tepat waktu + evaluasi per jam
 */
function startReminderJob(options = {}) {
  if (scheduledTask) return scheduledTask;

  // Jalankan setiap menit ('* * * * *') agar Web Push tepat sesuai HH:MM pilihan pengguna
  scheduledTask = cron.schedule('* * * * *', async () => {
    try {
      await runMinutePushReminders(options);
      const now = new Date();
      if (now.getMinutes() === 0) {
        const result = await runReminderOnce(options);
        console.log(`[Cron Job Jam] Evaluasi ${result.evaluated} user, terkirim: ${result.sent}, dilewati: ${result.skipped}`);
      }
    } catch (err) {
      console.error('[Cron Job Error]:', err.message);
    }
  });

  console.log('[FitStreak Job] Penjadwal pengingat harian & Web Push (per menit) aktif.');
  return scheduledTask;
}

function stopReminderJob() {
  if (scheduledTask) {
    scheduledTask.stop();
    scheduledTask = null;
    console.log('[FitStreak Job] Penjadwal pengingat harian dihentikan.');
  }
}

module.exports = {
  startReminderJob,
  stopReminderJob,
  runReminderOnce,
  runMinutePushReminders,
  defaultWebPushNotifier,
  getVapidPublicKey,
  savePushSubscription,
  getPushSubscription,
  saveReminderPreference,
  getReminderPreference,
  sendPushToUser
};
