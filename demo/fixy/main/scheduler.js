// Runs bots' recurring jobs (proactive work). Checks every 30s.
class Scheduler {
  constructor(store, agent) {
    this.store = store;
    this.agent = agent;
    this.timer = null;
  }
  start() {
    this.timer = setInterval(() => this.tick(), 30_000);
    setTimeout(() => this.tick(), 5000);
  }
  isDue(job, now = new Date()) {
    if (!job.enabled) return false;
    const s = job.schedule || {};
    if (s.type === 'interval') return now.getTime() - (job.lastRun || job.createdAt || 0) >= (s.minutes || 60) * 60_000;
    if (s.type === 'daily') {
      const [h, m] = String(s.time || '09:00').split(':').map(Number);
      const target = new Date(now); target.setHours(h, m || 0, 0, 0);
      if (now < target) return false;
      if (s.days?.length && !s.days.includes(now.getDay())) return false;
      return (job.lastRun || job.createdAt || 0) < target.getTime();
    }
    return false;
  }
  tick() {
    for (const job of this.store.data.jobs) {
      if (this.isDue(job)) this.agent.runJob(job).catch(() => {});
    }
  }
}
module.exports = { Scheduler };
