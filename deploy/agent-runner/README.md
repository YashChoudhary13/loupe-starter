# Qimati agent runner (D143)

Runs on the Canada VPS (`vps-f7d37609.vps.ovh.ca`, Ubuntu 26.04). Every 30 seconds it asks Loupe for one
queued Enhance job, downloads the phone photos, runs Claude Code with the `enhance` skill on them, and reports
back. The finals of new pieces arrive in Loupe's Pending grid through `POST /api/agent/images` (D142). A photo
judged a restock, or a possible one, is not rendered: it goes to the Restock section through
`POST /api/agent/restocks` (D148) and the owner picks use old image, generate new image or wrong restock. The batch folder stays under `/home/ubuntu/agent-batches/<label>/` with `claude.log` and `SUMMARY.md`.

## Install (once)

```sh
# Node 22, the two CLIs, Python tooling (done 2026-10-10)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs python3-venv rsync git
sudo npm i -g @anthropic-ai/claude-code @openai/codex
# The agent's brain, synced from the Mac: ~/.claude/skills, ~/.claude/projects/-home-ubuntu/memory,
# ~/Desktop/AI-Python (restock index + weights, venv at ~/Desktop/agent-venv), ~/.u2net, ~/Desktop/Qimati Memory (git mirror ~/qimati-memory.git)
# Secrets (owner-run from the Mac): sh ~/Desktop/Qimati/SERVERS/canada-agent-secrets.sh  -> ~/Desktop/.env, Qimati SEO credentials, /etc/qimati-agent/runner.env
# Logins, interactive, once:
claude login
codex login
CODEX_HOME=$HOME/.codex-2 codex login
# Runner files
sudo mkdir -p /opt/qimati-agent /etc/qimati-agent
sudo cp deploy/agent-runner/agent-runner.sh /opt/qimati-agent/ && sudo chmod 755 /opt/qimati-agent/agent-runner.sh
sudo cp deploy/agent-runner/run-job.prompt.md /etc/qimati-agent/
sudo cp deploy/agent-runner/qimati-agent-runner.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now qimati-agent-runner.timer
```

`/etc/qimati-agent/runner.env` (mode 600): `LOUPE_BASE_URL`, `AGENT_SECRET` (same value as the Loupe server's),
`RUNNER_NAME`, optional `WORK_DIR`, `CLAUDE_BIN`, `CLAUDE_TIMEOUT`, `ALLOWED_TOOLS`.

## Operate

- A batch is split into parts of up to `PART_SIZE` photos (default 5), at most `MAX_PARTS` (default 3), each worked by its own Claude Code session at the same time in `<label>/part-N/`; the catalogue matcher (`restock.py match part-1 part-2 …`) starts when the job is claimed and writes each part's sheets as it goes (`matcher.log`, `matcher.done`). 6 photos in two parts: 4 min 10 s (2026-10-10); one session doing 15 in sequence had taken 25.
- Job kinds: `batch` as above; `redo` (D145, one image sent back with a note, the render replaces it in place); `render` (D148, one photo the owner sent on from the Restock section, `restock` in `job.json` naming the old product or null for a new piece). `redo` and `render` run as one session on the job folder, about 4 minutes each, one after another.
- Same design under several SKUs: the session records `restock.py verdict <folder> <n> old <handle> "<note>" --also <handle> ...`; the push tool reads every named listing live (stock, price, status, image, creation date) and Loupe shows the latest first.
- Try it without Loupe: `LOCAL_FOLDER=<folder of photos> PUSH_FLAG=--dry /opt/qimati-agent/agent-runner.sh` (nothing claimed, reported or delivered).
- Logs: `~/agent-batches/runner.log`, per job `~/agent-batches/<label>/claude.log`; `journalctl -u qimati-agent-runner`.
- One job by hand: `sudo systemctl start qimati-agent-runner.service` (or `ENV_FILE=/etc/qimati-agent/runner.env /opt/qimati-agent/agent-runner.sh`).
- Claude runs with an explicit tool allowlist (`ALLOWED_TOOLS` in the script): file tools plus `python3`, the restock venv, `qdb`, `codex` and a few coreutils. No shell escape, no git, no permission bypass.
- A job that fails is marked `failed` in `/enhance` with the last log lines; the folder is kept for a re-run (`agent_job_claim` picks up running jobs whose lease lapsed).
- Codex credits: the renders spend the two Codex accounts (`~/.codex`, `~/.codex-2`). When both are out, `enhance.py codex` reports it and the job fails with that reason.

## D170: passes, limits and sign-in from Loupe (2026-11-14)

The runner now takes at most `MAX_PHOTOS` (15) photographs per pass and reports why the pass ended; Loupe sends the
undelivered ones back to the queue. `agent-control.py` runs beside it as `qimati-agent-control.service` and is what the
/enhance page talks to. Shared state is in `$WORK_DIR/.state/`:

| File | Meaning |
|---|---|
| `paused` | exists = the runner claims nothing (Pause / Resume on the page) |
| `hold` | `{until, reason, note}`: no claim until then (a limit, or a lost sign-in; Try now removes it) |
| `limits.json` | what the control service last read; older than ten minutes is ignored |
| `current` | label of the batch being worked on |

Install or update (the server's `run-job.prompt.md` is newer than this folder's: never copy it over):

```bash
sudo install -m 755 agent-runner.sh agent-control.py /opt/qimati-agent/
sudo install -m 644 qimati-agent-control.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now qimati-agent-control
journalctl -u qimati-agent-control -n 20     # "tick failed" lines mean Loupe did not answer
python3 /opt/qimati-agent/agent-control.py --limits   # the limits, once, as JSON
```

Install the runner only after Loupe has the D170 migration and release: it sends `max_photos` and the `pass` action.

## D182: the parcel runner (WhatsApp TRACKING window, 2026-12-01)

**It runs on server 3 since 2026-12-08**, under its own user and a sandboxed unit; the files installed there are newer than some here, so compare before
copying. `parcel-runner.py` is a second, separate runner. Once a minute it asks Loupe for a finished TRACKING window, has
Claude Code read the parcel photos (`claude -p --model claude-fable-5-2 --effort medium`, the server's own sign-in,
one tool: Read on the window folder), posts each reading, and says done; Loupe then sends the report to WhatsApp.
It uses the same `/etc/qimati-agent/runner.env` (`LOUPE_BASE_URL`, `AGENT_SECRET`); optional `PARCEL_MODEL`,
`PARCEL_EFFORT`, `PARCEL_CHUNK`. It does not look at the Enhance runner's pause, hold or Codex limits.

```bash
mkdir -p ~/parcel-windows
sudo install -m 755 parcel-runner.py /opt/qimati-agent/
sudo install -m 644 qimati-parcel-runner.service qimati-parcel-runner.timer /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now qimati-parcel-runner.timer
tail -f ~/parcel-windows/runner.log          # one line per photo: id, matched or review, orders, problem
/opt/qimati-agent/parcel-runner.py --local <folder of photos>   # read a folder, print the readings, Loupe not called
```

Install it only after Loupe has the D182 migration and release. Stop: `sudo systemctl disable --now qimati-parcel-runner.timer`
(photos then wait under To check on /find/parcels).

## D241: sizes from the ruler in the photograph (2026-12-28)

**The runner live on server 3 is newer than the one here.** Never copy this one over it: apply the D241 part of the diff to the live file.

A stock photograph may show the piece beside the L-shaped ruler (either side of it up), alone or as a second photograph of a piece, or a necklace on the bust with the centimetre scale drawn on its shoulder. `ruler_job.py` does the work around three short sessions of their own:

1. On a batch's first pass: `gather` looks for the ruler in every photograph of the batch. With both kinds in it, a session reads numbered contact sheets (`ruler_pair.prompt.md`) and `pairs` tells Loupe. The ruler photograph of a pair leaves the pass.
2. Every pass: `prepare` straightens what has a ruler. A photograph that shows the ruler itself is replaced by the table inside the L, so the render does not see the ruler; the original stays in `<label>/sizes/from/`. A ruler that cannot be read cannot be cut out either: such a photograph goes on as it is, and its draft says so. A bust photograph is never cut; `run-job.prompt.md` says that its marks are not part of the piece.
3. Beside the enhancing sessions one more (`ruler_measure.prompt.md`) names the parts and boxes in `sizes/parts.json`; `measure` finds the outline and refuses when it does not agree. `approve` says the session has looked at its pictures: without that no size is used.
4. Then `draw`: the image model draws each approved piece alone on pure white, from the phone photograph's close-up and its measured proportions, on the enhance skill's own ChatGPT seats (one picture a piece, three at most). A program checks the proportions (10%, 15% on a long thin piece), and sets the drawing on a centimetre scale at the measured size with a faint ₹10 coin (`ruler_chart.py`). The third session (`ruler_graph.prompt.md`) compares every drawing with the phone photograph, has it corrected (`redraw`) and `keep`s what is right. A piece it does not keep has a size and no size picture. A chain or bracelet without a part to draw gets a line along the photograph (`ruler_graph.py`).
5. `send` posts size and picture, or why there is none, and undoes a pair the session did not confirm. Loupe puts the picture on the product as its second one. A redo or a new render of a photograph with a size and its picture changes neither: the picture is drawn from the phone photograph, not from the enhanced one. With a size and no picture it is measured and drawn again.

The bust: the pendant hangs nearer to the camera than the scale, so sizes are taken times `NEARER` (0.96) in `ruler_bust.py`. It comes from the bust's shape, not from a measured piece. When one measured by hand differs: new value = this value x real size / Loupe's size.

- A failure anywhere here only costs the size: the photographs are enhanced and delivered as before. `sizes.log`, `sizes/claude.log` and `pairs/claude.log` tell why.
- Needs `python3` with OpenCV, numpy and Pillow for the runner's user (there since 2026-10). Off: move `/opt/qimati-agent/ruler_job.py` away.
- Files: `ruler.py`, `ruler_bust.py`, `ruler_measure.py`, `ruler_draw.py`, `ruler_graph.py`, `ruler_chart.py`, `ruler_job.py` in `/opt/qimati-agent/`; the three `ruler_*.prompt.md` in `/etc/qimati-agent/`.
- Check, also on the server before the runner is changed: `python3 test_ruler.py 12` (drawn pieces of known size) and `python3 test_ruler_job.py` (what Loupe is told when a session dies, a pair is wrong or Loupe restarts). Seconds each, nothing is sent, no picture is drawn. On the server through `as-runner.sh --offline`: without it the sandbox blocks the pretend Loupe and the second test hangs.

Install only after Loupe has the D241 migration and release.
