# Moonbase Coding Judge for Vercel

Participants open `/`, select **Join**, and enter their team name.
The two-hour timer starts when the server accepts their entry. Problem B is locked until an accepted Problem A submission. Use a fresh event ID when upgrading an existing rehearsal to team-only registration. The countdown
survives refresh, and the server closes new judge requests at the deadline.
The workspace supports both problems, reference runs, custom cases and
submissions in Python, C, C++, Java and JavaScript.

The organizer dashboard is a separate Vercel project supplied as
`Moonbase-Organizer.zip`. Share the participant URL with teams and use the
same event ID and Upstash Redis database in both deployments. The participant
site contains no organizer pages or dashboard API.

## 1. Start the sandbox worker

Use a dedicated Ubuntu x86-64 host or VM with the Moonbase v10 toolchains,
Bubblewrap and util-linux. Use a non-root runner account on a host with
resource limits and no personal or institutional files. The v10 ZIP provides
the language toolchains. The Python and JavaScript source in this Vercel ZIP
fits in Git, and the v10 toolchain binaries remain on the worker machine.

If you already set up the `moonbase-runner` account and copied v10 into
`/var/lib/moonbase-runner/judge`, run the following from the extracted
Vercel project directory. Adjust the paths if your v10 copy is elsewhere.

```bash
sudo install -d -m 0755 /var/lib/moonbase-runner/web-worker
sudo install -m 0644 runner/worker.py runner/judge.py runner/isolation.py /var/lib/moonbase-runner/web-worker/
v10=/var/lib/moonbase-runner/judge
worker=/var/lib/moonbase-runner/web-worker/worker.py
sudo -u moonbase-runner -H "$v10/toolchains/python/bin/python3" -E -s -B "$worker" \
  --toolchains "$v10/toolchains" --check-sandbox
```

Confirm that all five languages pass. The worker uses the updated
compile-only file-descriptor limit for Zig. Create a token file and start
the worker:

```bash
sudo -u moonbase-runner -H sh -c 'umask 077; set -C; openssl rand -hex 32 > /var/lib/moonbase-runner/vercel-runner.token'

sudo -u moonbase-runner -H "$v10/toolchains/python/bin/python3" -E -s -B "$worker" \
  --toolchains "$v10/toolchains" \
  --token-file /var/lib/moonbase-runner/vercel-runner.token
```

The first command protects an existing token from replacement. Use the same
token in Vercel. To read it for that setup, run
`sudo cat /var/lib/moonbase-runner/vercel-runner.token` privately.

The worker binds to loopback on port 8770 and requires a bearer token. Put an
HTTPS reverse proxy in front of it with a hostname reachable by Vercel.
For Caddy, adapt `runner/Caddyfile.example` to your worker hostname and
apply it to the Caddy installation on that host. A private address such as
`10.196.208.199` is only reachable within its LAN. Use an approved hosted VM
or an HTTPS connection approved by your lab administrator for a lab host.
Expose the HTTPS proxy, and keep port 8770 on loopback. The proxy must allow
up to four minutes for a compile and test request. Keep the worker running
while the event is open.

## 2. Configure Vercel

1. Create an Upstash Redis database and obtain its HTTPS REST URL and write
   token. Keep them out of Git.
2. Put this directory in a Git repository and import it as a Vercel project.
   Use this directory as the project root. The checked-in Vercel settings
   serve the static pages and API functions. Use Fluid Compute so the judge
   function can wait for cold builds.
3. Add these Vercel environment variables for the event deployment.

| Variable | Value |
| --- | --- |
| `MOONBASE_EVENT` | A new lowercase event ID, such as `etu-2026`. Use a different ID for rehearsal and the real contest. |
| `MOONBASE_SESSION_SECRET` | A participant-only secret of at least 32 characters. Generate with `openssl rand -hex 32`. |
| `MOONBASE_PARTICIPANT_CODE` | A shared entry code for the event. Leave empty for open registration. |
| `UPSTASH_REDIS_REST_URL` | The Upstash Redis REST URL. |
| `UPSTASH_REDIS_REST_TOKEN` | The Upstash Redis write token. |
| `MOONBASE_RUNNER_URL` | The HTTPS URL of the worker's reverse proxy, e.g. `https://judge.example.edu`. |
| `MOONBASE_RUNNER_TOKEN` | Contents of the worker token file. |

4. Deploy this participant site. Deploy the organizer ZIP separately, following
   its README. From a second device, join a rehearsal event, run a solution,
   switch tabs, and confirm the separate organizer feed shows the right
   team name. Test C and C++ with a cold compiler cache. Run your
   final load check with the lab's expected number of teams.
5. Keep a separate event ID for each event. Participant sessions last one day.
   The dashboard keeps the most recent 2,000 records, which expire 24 hours
   after the final write. On the dashboard up to 200 matching rows display
   at once, with team filtering across the retained records.

## Scoring and reviews

The server logs formal submissions with the selected language, judge verdict,
and elapsed time from team entry to **Submit**, excluding judge turnaround.
Each accepted problem earns a language base plus a speed bonus from 0 to 99.

| Language | Base |
| --- | ---: |
| C++ | 500 |
| Java | 400 |
| Python | 300 |
| C | 200 |
| JavaScript | 100 |

The speed bonus is the floor of 99 times the fraction of two hours remaining
at submission. A team's best accepted score for each problem counts toward
its total. Sample runs and tests marked incorrect earn zero. Focus flags
and Gemini reviews do not affect points, verdicts, or the Problem B unlock.

Set `MOONBASE_GEMINI_REVIEW=1` on the participant deployment to queue formal
submissions for review. Set `GEMINI_API_KEY` only on the organizer project.
For review, submitted code and problem, declared language, elapsed time
and verdict are sent to Gemini. Team names and focus reports stay in Moonbase.
The queue keeps code for up to 24 hours and deletes it after processing.
Tell teams about page focus reporting and code review before the contest.

## Fullscreen contest mode

On the coding page, select **Enter fullscreen**. Editing, run buttons, and
submissions are paused in the webpage when it exits fullscreen or loses
focus. The timer continues, and exiting fullscreen is reported in the
organizer feed. Opening the coding link directly in a desktop browser is
required. Escape can exit fullscreen. A normal webpage cannot lock browser
tabs, desktop shortcuts, or other apps.

Use the same `MOONBASE_EVENT`, `UPSTASH_REDIS_REST_URL`, and
`UPSTASH_REDIS_REST_TOKEN` in both Vercel projects. Participant actions write
events and scores to that database. The organizer's authenticated server
reads and streams that event's records to its dashboard. Use separate
session secrets per project. The two project URLs can remain separate.
