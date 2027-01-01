# Local database port isolation and recovery

Saved application and database ports are checked on every launch. An occupied
API port is replaced. An occupied database port is reused only after a connection
using the local credentials verifies MongoDB getCmdLineOpts storage.dbPath against
the real path of this installation's data directory. An unknown listener selects
a free database port. Port choices are written by replacement, not truncation.

The desktop also handles a port becoming occupied after that initial check,
while its runtime and database are loading. Only an EADDRINUSE bind failure
retries on an OS-assigned free port; other errors remain visible. The actual
listener port is published to the desktop and saved without changing MongoDB
settings. This covers simultaneous launches of separate local profiles. Request
handlers and authentication stay on the same HTTP server; no second listener or
firewall exception is created. These settings remain installation-local and are
not business data to synchronize.

Resolved local MongoDB ports are applied to loopback connection URIs, including
credential-store reads and the cloud-local URI used by the separately delivered
sync agent. Remote database URIs are not rewritten. Credentials and the data
folder are preserved. The desktop single-instance lock remains enabled.

An unexpected exit, including a signal or exit code zero, enters bounded recovery:
1, 5 and 15 second delays, at most three attempts within five minutes. Concurrent
notifications share the recovery operation. Shutdown cancels pending attempts.
A wrong-profile listener or less than 256 MB available on the database volume
stops recovery with an actionable error. Readiness verifies the actual database,
not just an open TCP socket. Startup never removes database locks, and automatic
startup/recovery does not run MongoDB repair. Normal journal replay is MongoDB's
responsibility. No automatic backup restore or deletion is performed.

Scope: these are local process/port decisions, not shared business data. No sync
collection changes or Gateway deployment is needed. Existing business-data sync
continues through the resolved local URI; live cloud-to-till verification remains
pending. A running external MongoDB process is not killed or modified.

Verification includes real occupied loopback listeners, wrong-profile rejection,
credential URI preservation, bounded retries and shutdown cancellation. The
opt-in tests/database-restart-real.cjs test starts an isolated real MongoDB,
writes a journal-confirmed synthetic record, kills only that test process,
restarts it through the manager and verifies the record. It uses smaller test
journal files to fit constrained disks. It is not an installed EXE acceptance test.

The Mt. Kenya screenshot is a generic failed-recovery message, not proof of a
port conflict. Obtain that machine's database log and process/port details before
assigning an incident root cause. The local Kayal profile separately recorded a
diagnostic write failure and insufficient disk space on 11 December 2026.
