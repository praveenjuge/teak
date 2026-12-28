/**
 * The backend's one Cron Trigger. Its timed jobs and their own schedules
 * are `CRON_JOBS` in apps/backend/src/backend/background/sweeps.ts.
 */
export const BACKEND_TICK = "*/15 * * * *";
