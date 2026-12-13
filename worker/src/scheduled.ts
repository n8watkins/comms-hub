// The cron trigger (wrangler.jsonc "triggers"): every run starts every job, side by side. A job that
// throws or rejects is logged and never stops the others; the run itself never fails, so one broken job
// cannot keep the rest from running on the next trigger either.
//
// The jobs:
//   contacts_refresh  refresh the Google contacts cache when it is older than CONTACTS_REFRESH_HOURS
//   hold_expiry       delete calendar holds nobody decided on in time, and email the owner once
//   daily_digest      send "Today's calls" once a day at DIGEST_TIME (CALL_EMAILS daily or both; digest.ts)
//   weekly_summary    send "This week's calls" once a week on WEEKLY_SUMMARY_DAY at DIGEST_TIME (WEEKLY_SUMMARY on; weekly.ts)
//   db_backup         write the nightly database backup to R2 once a day at BACKUP_TIME (backup.ts)
//   retention         remove recordings and transcripts past the owner's periods, prune internal logs (retention.ts)
//   balance_check     read the Telnyx balance once a day at BALANCE_CHECK_TIME and email when it is low (balance.ts)
// To add one, list it in scheduledJobs (index.ts) and in worker/README.md, "Cron".

export interface ScheduledJob {
  name: string;
  run: () => Promise<unknown>;
}

export interface JobResult {
  name: string;
  ok: boolean;
}

export async function runJobs(jobs: ScheduledJob[], log: (event: string, data?: Record<string, unknown>) => void): Promise<JobResult[]> {
  const settled = await Promise.allSettled(jobs.map((job) => Promise.resolve().then(job.run)));
  return settled.map((s, i) => {
    const name = jobs[i]?.name ?? "unknown";
    if (s.status === "rejected") log("scheduled_job_failed", { job: name, message: String(s.reason) });
    return { name, ok: s.status === "fulfilled" };
  });
}
