//! Sidecar supervisor: spawn, heartbeat, restart policy, ordered shutdown.
//!
//! The PRD (§4.A.4) is specific about the failure behaviour, and each rule below
//! exists because the alternative loses data or leaves two engines running:
//!
//! - **Ordered shutdown.** Rust asks the sidecar to stop over RPC, which runs
//!   `torrentShutdown` (so resume data is written), flushes playtime, and closes
//!   LevelDB. Only after the reply, or the timeout, is the process killed.
//! - **Wait for the old process.** The next spawn happens after the previous
//!   child has been reaped. LevelDB takes an exclusive lock, and two torrent
//!   engines on one resume file corrupt it.
//! - **Heartbeat.** A sidecar that is alive but wedged is worse than a dead one:
//!   it holds the lock and never answers. Missing heartbeats kill it.
//! - **In-flight rejection.** Requests pending when the process dies fail with
//!   `sidecar_restarted` instead of hanging forever.
//! - **Restart budget.** Three restarts in a minute and the supervisor stops and
//!   asks the user, because a crash loop is a bug report, not something to hide
//!   behind an infinite retry.

pub mod config;
pub mod protocol;
mod rpc;

use std::collections::{HashMap, VecDeque};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, Mutex, Notify};

use config::SidecarConfig;
use protocol::{HostMessage, SidecarMessage, WireError, PROTOCOL_VERSION};

/// How often the shell pings the sidecar.
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(3);
/// How long the sidecar may stay silent before it is considered wedged.
const HEARTBEAT_TIMEOUT: Duration = Duration::from_secs(12);
/// Restart budget: at most this many restarts inside `RESTART_WINDOW`.
const RESTART_BUDGET: usize = 3;
const RESTART_WINDOW: Duration = Duration::from_secs(60);
/// A single `invoke` may take this long before the renderer sees a timeout.
/// Torrent metadata resolution is the slowest legitimate call.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
/// Delay before respawning, so a crash loop does not spin the CPU.
const RESPAWN_DELAY: Duration = Duration::from_millis(250);
/// How long a renderer call waits for a starting sidecar before it is rejected.
/// A cold start on a slow disk can take a second or two; 30 s is generous.
const READY_WAIT: Duration = Duration::from_secs(30);
/// Poll interval while waiting for readiness. Readiness lives behind the same
/// mutex as the request queue, so a short poll avoids a second notification
/// channel that could miss a wakeup between the check and the wait.
const READY_POLL: Duration = Duration::from_millis(50);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SidecarStatus {
    Starting,
    Ready,
    Restarting,
    GaveUp,
    Stopped,
}

struct Inner {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    generation: u64,
    ready: bool,
    gave_up: bool,
    shutting_down: bool,
    restarts: VecDeque<std::time::Instant>,
    last_heartbeat: Option<std::time::Instant>,
    pending: HashMap<String, oneshot::Sender<Result<Value, WireError>>>,
    next_request_id: u64,
    status: SidecarStatus,
    last_error: Option<String>,
    /// Signalled when the sidecar answers the shutdown control message.
    shutdown_done: Option<oneshot::Sender<()>>,
    /// Controls posted before the sidecar reported `ready`, flushed once on
    /// `Ready`. See [`StartupAction`].
    pending_startup: Vec<StartupAction>,
    /// True once the current child's stdout closed. The supervisor counts the
    /// child as stalled so the watchdog reaps it even though `ready` was
    /// cleared and a live process would otherwise never be polled out.
    stdout_closed: bool,
}

/// A shell control that arrived before the sidecar was ready to read it.
///
/// `spawn_child()` runs in the supervisor task after `setup()` returns, so a
/// cold-start deep link or `--big-picture` forwarded during setup hit the empty
/// `stdin` slot and was dropped. Those controls queue here and flush once,
/// after `Ready` and the window-attach notices.
#[derive(Debug, Clone, PartialEq, Eq)]
enum StartupAction {
    DeepLink(String),
    SecondInstance {
        url: Option<String>,
        force_big_picture: bool,
    },
    OpenBigPicture,
}

impl StartupAction {
    fn to_host_message(&self) -> HostMessage<'_> {
        match self {
            StartupAction::DeepLink(url) => HostMessage::deep_link(url),
            StartupAction::SecondInstance {
                url,
                force_big_picture,
            } => HostMessage::second_instance(url.as_deref(), *force_big_picture),
            StartupAction::OpenBigPicture => HostMessage::open_big_picture(),
        }
    }
}

/// Drains queued startup controls in arrival order; a second call yields none.
fn drain_startup_actions(pending: &mut Vec<StartupAction>) -> Vec<StartupAction> {
    std::mem::take(pending)
}

pub struct Supervisor {
    app: AppHandle,
    config: SidecarConfig,
    inner: Mutex<Inner>,
    /// Wakes the run loop when the user asks for a restart after `GaveUp`.
    wake: Notify,
    last_heartbeat_seq: AtomicU64,
}

impl Supervisor {
    pub fn new(app: AppHandle, config: SidecarConfig) -> Arc<Self> {
        Arc::new(Self {
            app,
            config,
            inner: Mutex::new(Inner {
                child: None,
                stdin: None,
                generation: 0,
                ready: false,
                gave_up: false,
                shutting_down: false,
                restarts: VecDeque::new(),
                last_heartbeat: None,
                pending: HashMap::new(),
                next_request_id: 1,
                status: SidecarStatus::Starting,
                last_error: None,
                shutdown_done: None,
                pending_startup: Vec::new(),
                stdout_closed: false,
            }),
            wake: Notify::new(),
            last_heartbeat_seq: AtomicU64::new(0),
        })
    }

    /// Starts the supervisor loop. Returns immediately.
    pub fn start(self: &Arc<Self>) {
        let supervisor = Arc::clone(self);

        tauri::async_runtime::spawn(async move {
            supervisor.run_loop().await;
        });

        let heartbeat = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            heartbeat.watchdog_loop().await;
        });
    }

    pub async fn status(&self) -> Value {
        let inner = self.inner.lock().await;

        json!({
            "status": inner.status,
            "ready": inner.ready,
            "generation": inner.generation,
            "pendingRequests": inner.pending.len(),
            "restartsInWindow": inner.restarts.len(),
            "lastError": inner.last_error,
        })
    }

    /// Renderer → sidecar. Fails fast when the sidecar is not usable.
    pub async fn invoke(
        &self,
        channel: &str,
        args: &[Value],
        window_label: Option<&str>,
    ) -> Result<Value, WireError> {
        self.request_channel(channel, args, window_label, true)
            .await
    }

    /// Renderer → sidecar, fire and forget.
    pub async fn send(
        &self,
        channel: &str,
        args: &[Value],
        window_label: Option<&str>,
    ) -> Result<(), WireError> {
        self.request_channel(channel, args, window_label, false)
            .await
            .map(|_| ())
    }

    async fn request_channel(
        &self,
        channel: &str,
        args: &[Value],
        window_label: Option<&str>,
        expects_result: bool,
    ) -> Result<Value, WireError> {
        // A cold start races the renderer: the window loads in well under a
        // second, while the sidecar still has to open LevelDB and announce
        // `ready`. Rejecting immediately with `sidecar_starting` broke the
        // first paint in the packaged app, where `main.tsx` awaits
        // `isStaging()` before it mounts React. Wait for readiness instead,
        // with a bound so a sidecar that never starts still fails visibly.
        let deadline = tokio::time::Instant::now() + READY_WAIT;

        let (id, receiver) = loop {
            let mut inner = self.inner.lock().await;

            if inner.gave_up {
                return Err(WireError::new(
                    "sidecar_unavailable",
                    "The background service stopped after repeated failures. Use \"Try again\".",
                ));
            }

            if !inner.ready {
                drop(inner);

                if tokio::time::Instant::now() >= deadline {
                    return Err(WireError::new(
                        "sidecar_starting",
                        "The background service is still starting.",
                    ));
                }

                tokio::time::sleep(READY_POLL).await;
                continue;
            }

            let id = inner.next_request_id.to_string();
            inner.next_request_id += 1;

            let (sender, receiver) = oneshot::channel();
            inner.pending.insert(id.clone(), sender);

            let message = if expects_result {
                HostMessage::Invoke {
                    id: &id,
                    channel,
                    args,
                    window_label,
                }
            } else {
                HostMessage::Send {
                    id: &id,
                    channel,
                    args,
                    window_label,
                }
            };

            if let Err(error) = write_message(&mut inner, &message).await {
                inner.pending.remove(&id);
                return Err(error);
            }

            break (id, receiver);
        };

        match tokio::time::timeout(REQUEST_TIMEOUT, receiver).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err(WireError::new(
                "sidecar_restarted",
                "The background service restarted before the request finished.",
            )),
            Err(_) => {
                self.inner.lock().await.pending.remove(&id);
                Err(WireError::new(
                    "request_timeout",
                    format!("{channel} did not answer within {REQUEST_TIMEOUT:?}"),
                ))
            }
        }
    }

    /// Asks the sidecar to stop cleanly, then makes sure it is gone.
    pub async fn shutdown(&self, timeout_ms: u64) {
        let wait = {
            let mut inner = self.inner.lock().await;
            inner.shutting_down = true;
            inner.status = SidecarStatus::Stopped;

            let (sender, receiver) = oneshot::channel();
            inner.shutdown_done = Some(sender);

            let message = HostMessage::shutdown(timeout_ms);
            if let Err(error) = write_message(&mut inner, &message).await {
                eprintln!("[supervisor] cannot send shutdown: {}", error.message);
            }

            receiver
        };

        // Give the sidecar its budget, plus a small margin for the last write.
        let budget = Duration::from_millis(timeout_ms) + Duration::from_millis(500);
        let graceful = tokio::time::timeout(budget, wait).await.is_ok();

        if !graceful {
            eprintln!("[supervisor] shutdown timed out; killing the sidecar");
        }

        self.kill_and_reap().await;
    }

    /// User-initiated restart after the supervisor gave up.
    pub async fn restart(&self) -> Result<(), WireError> {
        {
            let mut inner = self.inner.lock().await;
            inner.gave_up = false;
            inner.restarts.clear();
            inner.status = SidecarStatus::Restarting;
            inner.last_error = None;
        }

        self.wake.notify_one();
        Ok(())
    }

    async fn kill_and_reap(&self) {
        let mut child = {
            let mut inner = self.inner.lock().await;
            // Clear `ready` before awaiting the reap so controls announced in
            // the meantime queue for the replacement child instead of writing
            // to the dead one.
            inner.ready = false;
            inner.stdin.take();
            inner.child.take()
        };

        if let Some(child) = child.as_mut() {
            // `start_kill` is non-blocking; `wait` reaps the process so the next
            // spawn cannot race the LevelDB lock. A kill that fails because the
            // process already exited is the outcome we wanted, so it is reported
            // rather than propagated as an error.
            if let Err(error) = child.start_kill() {
                eprintln!("[supervisor] cannot signal the sidecar: {error}");
            }
            if let Err(error) = child.wait().await {
                eprintln!("[supervisor] cannot reap the sidecar: {error}");
            }
        }
    }

    async fn run_loop(self: Arc<Self>) {
        loop {
            {
                let mut inner = self.inner.lock().await;
                if inner.shutting_down {
                    break;
                }

                if inner.gave_up {
                    drop(inner);
                    self.wake.notified().await;
                    continue;
                }

                inner.status = SidecarStatus::Starting;
            }

            self.emit_status().await;

            match self.spawn_child().await {
                Ok(generation) => {
                    self.wait_for_exit(generation).await;
                }
                Err(error) => {
                    let mut inner = self.inner.lock().await;
                    inner.last_error = Some(error.message.clone());
                }
            }

            let should_restart = {
                let mut inner = self.inner.lock().await;

                inner.ready = false;
                inner.stdin.take();
                inner.child.take();

                reject_pending(&mut inner, "sidecar_restarted");

                if inner.shutting_down {
                    false
                } else {
                    let exhausted = record_restart(&mut inner.restarts, std::time::Instant::now());

                    if exhausted {
                        inner.gave_up = true;
                        inner.status = SidecarStatus::GaveUp;
                    } else {
                        inner.status = SidecarStatus::Restarting;
                    }

                    true
                }
            };

            self.emit_status().await;

            if !should_restart {
                break;
            }

            if self.inner.lock().await.gave_up {
                // A hidden launch (autostart, deep link, `--big-picture`) has
                // no tray without the sidecar; show `main` so the failure is
                // visible instead of leaving nothing on screen.
                self.reveal_main_window();
                continue;
            }

            tokio::time::sleep(RESPAWN_DELAY).await;
        }

        self.emit_status().await;
    }

    async fn spawn_child(self: &Arc<Self>) -> Result<u64, WireError> {
        let mut command = Command::new(&self.config.node);
        command
            .arg(&self.config.script)
            .current_dir(&self.config.working_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        for (key, value) in &self.config.env {
            command.env(key, value);
        }

        #[cfg(windows)]
        {
            // CREATE_NO_WINDOW: the sidecar must not flash a console window.
            // `tokio::process::Command` exposes this inherently on Windows.
            command.creation_flags(0x0800_0000);
        }

        let mut child = command.spawn().map_err(|error| {
            WireError::new(
                "sidecar_spawn_failed",
                format!("cannot start {}: {error}", self.config.node.display()),
            )
        })?;

        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        let generation = {
            let mut inner = self.inner.lock().await;
            inner.generation += 1;
            inner.child = Some(child);
            inner.stdin = stdin;
            inner.last_heartbeat = None;
            inner.stdout_closed = false;
            inner.generation
        };

        if let Some(stdout) = stdout {
            let reader = Arc::clone(self);
            tauri::async_runtime::spawn(async move {
                reader.read_loop(generation, stdout).await;
            });
        }

        if let Some(stderr) = stderr {
            let mut lines = BufReader::new(stderr).lines();
            tauri::async_runtime::spawn(async move {
                while let Ok(Some(line)) = lines.next_line().await {
                    // The sidecar's own diagnostics. Kept on the shell's stderr
                    // so `yarn tauri dev` shows them next to the Rust log.
                    eprintln!("[sidecar] {line}");
                }
            });
        }

        Ok(generation)
    }

    /// Waits until the current child is gone, without holding the lock.
    async fn wait_for_exit(&self, generation: u64) {
        loop {
            tokio::time::sleep(Duration::from_millis(200)).await;

            let mut inner = self.inner.lock().await;

            if inner.generation != generation {
                return;
            }

            let Some(child) = inner.child.as_mut() else {
                return;
            };

            match child.try_wait() {
                Ok(Some(status)) => {
                    if !status.success() {
                        inner.last_error = Some(format!("sidecar exited with {status}"));
                    }
                    inner.child.take();
                    return;
                }
                Ok(None) => continue,
                Err(error) => {
                    inner.last_error = Some(format!("cannot poll the sidecar: {error}"));
                    inner.child.take();
                    return;
                }
            }
        }
    }

    async fn read_loop(self: Arc<Self>, generation: u64, stdout: tokio::process::ChildStdout) {
        let mut lines = BufReader::new(stdout).lines();

        loop {
            match lines.next_line().await {
                Ok(Some(line)) => {
                    if line.trim().is_empty() {
                        continue;
                    }

                    match serde_json::from_str::<SidecarMessage>(&line) {
                        Ok(message) => self.handle_message(generation, message).await,
                        Err(error) => {
                            eprintln!("[supervisor] unparseable sidecar line: {error}");
                        }
                    }
                }
                Ok(None) => {
                    self.mark_child_gone(generation).await;
                    return;
                }
                Err(error) => {
                    eprintln!("[supervisor] cannot read sidecar stdout: {error}");
                    self.mark_child_gone(generation).await;
                    return;
                }
            }
        }
    }

    /// Marks the sidecar not ready once its stdout closes, when it is still
    /// the current generation, so controls queue for the replacement child.
    /// `stdout_closed` tells the watchdog to reap a child that stays alive.
    async fn mark_child_gone(&self, generation: u64) {
        let mut inner = self.inner.lock().await;
        if inner.generation == generation {
            inner.ready = false;
            inner.stdout_closed = true;
        }
    }

    async fn handle_message(self: &Arc<Self>, generation: u64, message: SidecarMessage) {
        match message {
            SidecarMessage::Ready {
                protocol_version,
                pid,
                boot_ms,
            } => {
                if protocol_version != PROTOCOL_VERSION {
                    eprintln!(
                        "[supervisor] protocol mismatch: sidecar speaks v{protocol_version}, shell speaks v{PROTOCOL_VERSION}"
                    );
                    self.kill_and_reap().await;
                    return;
                }

                {
                    let mut inner = self.inner.lock().await;
                    if inner.generation != generation {
                        return;
                    }
                    inner.last_heartbeat = Some(std::time::Instant::now());
                }

                eprintln!("[supervisor] sidecar ready pid={pid} boot={boot_ms}ms");

                self.announce_windows().await;
                // `flush_pending_startup` flips `ready` only after the queued
                // startup controls are written, so a deep link arriving while
                // these awaits run still queues behind them in arrival order.
                if !self.flush_pending_startup(generation).await {
                    // A queued control could not be written. Treat the child as
                    // unusable so the supervisor respawns it and retries the
                    // queue on the next `Ready`.
                    self.kill_and_reap().await;
                    return;
                }
                self.emit_status().await;
            }

            SidecarMessage::Result { id, result } => {
                let sender = self.inner.lock().await.pending.remove(&id);
                if let Some(sender) = sender {
                    if sender.send(Ok(result)).is_err() {
                        eprintln!("[supervisor] request {id} has no waiting caller");
                    }
                }
            }

            SidecarMessage::Error { id, error } => {
                let sender = self.inner.lock().await.pending.remove(&id);
                if let Some(sender) = sender {
                    if sender.send(Err(error)).is_err() {
                        eprintln!("[supervisor] request {id} has no waiting caller");
                    }
                }
            }

            SidecarMessage::Event { channel, payload } => {
                if !crate::ipc::is_event_channel_allowed(&channel) {
                    eprintln!("[supervisor] dropped event on non-allowlisted channel: {channel}");
                    return;
                }

                if let Err(error) = self.app.emit(
                    "sphinx:ipc-event",
                    json!({ "channel": channel, "payload": payload }),
                ) {
                    eprintln!("[supervisor] cannot forward event {channel}: {error}");
                }
            }

            SidecarMessage::Rpc { id, method, params } => {
                // Never await a host RPC on the read loop: `dialog.showOpenDialog`
                // waits for the user and a slow update check waits for the
                // network. Awaiting here stopped heartbeats, so the watchdog
                // killed a sidecar that was only waiting for its shell request.
                let supervisor = Arc::clone(self);

                tauri::async_runtime::spawn(async move {
                    let result = rpc::handle(&supervisor.app, &supervisor, &method, params).await;

                    let message = match result {
                        Ok(value) => HostMessage::RpcResult {
                            id: &id,
                            result: value,
                        },
                        Err(error) => HostMessage::RpcError { id: &id, error },
                    };

                    let mut inner = supervisor.inner.lock().await;

                    // The generation that asked may already be gone; answering
                    // its replacement with an id it never sent is just noise.
                    if inner.generation != generation {
                        return;
                    }

                    if let Err(error) = write_message(&mut inner, &message).await {
                        eprintln!("[supervisor] cannot answer rpc {method}: {}", error.message);
                    }
                });
            }

            SidecarMessage::Heartbeat { seq } => {
                self.last_heartbeat_seq.store(seq, Ordering::Relaxed);
                self.inner.lock().await.last_heartbeat = Some(std::time::Instant::now());
            }

            SidecarMessage::ShutdownComplete { reason, failures } => {
                if !failures.is_empty() {
                    eprintln!(
                        "[supervisor] sidecar shutdown finished with failures: {}",
                        failures.join("; ")
                    );
                }
                eprintln!("[supervisor] sidecar shutdown complete ({reason})");

                if let Some(sender) = self.inner.lock().await.shutdown_done.take() {
                    if sender.send(()).is_err() {
                        eprintln!("[supervisor] shutdown waiter is gone");
                    }
                }
            }
        }
    }

    /// Tells the sidecar which windows already exist, so `webContents.send`
    /// reaches them. Without this the sidecar's `WindowManager` has no window
    /// and every event is silently dropped.
    async fn announce_windows(self: &Arc<Self>) {
        let windows: Vec<(String, String)> = self
            .app
            .webview_windows()
            .into_iter()
            .map(|(label, window)| {
                let url = window.url().map(|url| url.to_string()).unwrap_or_default();
                (label, url)
            })
            .collect();

        let mut inner = self.inner.lock().await;

        for (label, url) in windows {
            let message = HostMessage::window_attached(&label, 0, &url);
            if let Err(error) = write_message(&mut inner, &message).await {
                eprintln!(
                    "[supervisor] cannot announce window {label}: {}",
                    error.message
                );
            }
        }
    }

    pub async fn announce_window(&self, label: &str, url: &str) {
        let mut inner = self.inner.lock().await;
        let message = HostMessage::window_attached(label, 0, url);
        if let Err(error) = write_message(&mut inner, &message).await {
            eprintln!(
                "[supervisor] cannot announce window {label}: {}",
                error.message
            );
        }
    }

    /// Forwards update download progress (bytes received, total when known).
    pub async fn announce_update_progress(&self, downloaded: u64, total: Option<u64>) {
        let mut inner = self.inner.lock().await;
        let message = HostMessage::update_progress(downloaded, total);
        if let Err(error) = write_message(&mut inner, &message).await {
            eprintln!(
                "[supervisor] cannot forward update progress: {}",
                error.message
            );
        }
    }

    /// Forwards a tray menu click to the sidecar.
    ///
    /// The `click` closures live in `createSystemTray` (sidecar side); Rust only
    /// owns the native menu, so it reports which id was chosen and nothing else.
    pub async fn announce_tray_click(&self, item_id: &str) {
        let mut inner = self.inner.lock().await;
        let message = HostMessage::tray_click(item_id);
        if let Err(error) = write_message(&mut inner, &message).await {
            eprintln!("[supervisor] cannot forward tray click: {}", error.message);
        }
    }

    /// Forwards a tray icon mouse event (`click`, `double-click`, `right-click`).
    pub async fn announce_tray_event(&self, kind: &str) {
        let mut inner = self.inner.lock().await;
        let message = HostMessage::tray_event(kind);
        if let Err(error) = write_message(&mut inner, &message).await {
            eprintln!("[supervisor] cannot forward tray event: {}", error.message);
        }
    }

    /// Forwards a `sphinx://` URL (first launch or while running).
    pub async fn announce_deep_link(&self, url: &str) {
        let mut inner = self.inner.lock().await;

        if !inner.ready {
            inner
                .pending_startup
                .push(StartupAction::DeepLink(url.to_string()));
            return;
        }

        let message = HostMessage::deep_link(url);
        if let Err(error) = write_message(&mut inner, &message).await {
            eprintln!("[supervisor] cannot forward deep link: {}", error.message);
        }
    }

    /// Forwards a second-instance launch: focus the first window and, when argv
    /// carried a deep link, run it.
    pub async fn announce_second_instance(&self, url: Option<&str>, force_big_picture: bool) {
        let mut inner = self.inner.lock().await;

        if !inner.ready {
            inner.pending_startup.push(StartupAction::SecondInstance {
                url: url.map(str::to_string),
                force_big_picture,
            });
            return;
        }

        let message = HostMessage::second_instance(url, force_big_picture);
        if let Err(error) = write_message(&mut inner, &message).await {
            eprintln!(
                "[supervisor] cannot forward second instance: {}",
                error.message
            );
        }
    }

    /// Opens Big Picture for a cold-start `--big-picture`, without raising or
    /// focusing `main` the way a second instance does.
    pub async fn announce_big_picture(&self) {
        let mut inner = self.inner.lock().await;

        if !inner.ready {
            inner.pending_startup.push(StartupAction::OpenBigPicture);
            return;
        }

        let message = HostMessage::open_big_picture();
        if let Err(error) = write_message(&mut inner, &message).await {
            eprintln!(
                "[supervisor] cannot forward big picture request: {}",
                error.message
            );
        }
    }

    /// Writes controls that were queued before the sidecar reported `ready`,
    /// then marks the sidecar ready so later controls take the direct path.
    ///
    /// Returns whether every queued write succeeded. Runs after
    /// `announce_windows()` so a window-attached notice reaches the sidecar
    /// first and `handleDeepLinkPath`/`handleSecondInstance` find the adopted
    /// main window instead of building a second proxy for it. If any write
    /// fails the caller tears the child down, so the whole batch stays queued
    /// in arrival order for the next `Ready` to replay. A stale `Ready` from a
    /// previous child returns early so it cannot write into the replacement's
    /// `stdin` or mark it ready before that child has booted, and a shutdown
    /// in progress drops the queue instead of acting on it.
    async fn flush_pending_startup(&self, generation: u64) -> bool {
        let mut inner = self.inner.lock().await;

        if inner.generation != generation {
            return true;
        }

        if inner.shutting_down {
            inner.pending_startup.clear();
            return true;
        }

        let pending = drain_startup_actions(&mut inner.pending_startup);
        let mut all_written = true;

        for action in &pending {
            let message = action.to_host_message();
            if let Err(error) = write_message(&mut inner, &message).await {
                eprintln!(
                    "[supervisor] cannot forward queued startup control: {}",
                    error.message
                );
                all_written = false;
                break;
            }
        }

        if !all_written {
            // The caller kills the child, so even controls written earlier in
            // this pass may never have been processed; replay the whole batch.
            inner.pending_startup = pending;
            return false;
        }

        inner.ready = true;
        inner.status = SidecarStatus::Ready;
        true
    }

    /// Shows the main window after the supervisor gives up, so a launch that
    /// started without a visible window is not left invisible without a tray.
    fn reveal_main_window(&self) {
        // Only hidden launches need the fallback; a normal launch may have
        // been minimised by the user.
        let started_hidden = self
            .app
            .try_state::<crate::platform::Startup>()
            .map(|startup| startup.starts_hidden())
            .unwrap_or(false);

        if !started_hidden {
            return;
        }

        if let Some(window) = self.app.get_webview_window("main") {
            if let Err(error) = window.unminimize() {
                eprintln!("[supervisor] cannot restore the main window after giving up: {error}");
            }
            if let Err(error) = window.show() {
                eprintln!("[supervisor] cannot show the main window after giving up: {error}");
            }
        }
    }

    /// Tells the sidecar the window painted its first frame (`ready-to-show`).
    pub async fn announce_window_ready(&self, label: &str) {
        let mut inner = self.inner.lock().await;
        let message = HostMessage::window_ready(label);
        if let Err(error) = write_message(&mut inner, &message).await {
            eprintln!(
                "[supervisor] cannot mark window {label} ready: {}",
                error.message
            );
        }
    }

    pub async fn announce_window_closed(&self, label: &str) {
        let mut inner = self.inner.lock().await;
        let message = HostMessage::window_detached(label);
        if let Err(error) = write_message(&mut inner, &message).await {
            eprintln!(
                "[supervisor] cannot detach window {label}: {}",
                error.message
            );
        }
    }

    async fn watchdog_loop(self: Arc<Self>) {
        let mut ticker = tokio::time::interval(HEARTBEAT_INTERVAL);

        loop {
            ticker.tick().await;

            let (ready, seq, stalled) = {
                let inner = self.inner.lock().await;
                let stalled = inner.child.is_some()
                    && (inner.stdout_closed
                        || (inner.ready
                            && is_stalled(inner.last_heartbeat, std::time::Instant::now())));
                (
                    inner.ready,
                    self.last_heartbeat_seq.load(Ordering::Relaxed),
                    stalled,
                )
            };

            if stalled {
                eprintln!("[supervisor] sidecar missed heartbeats or closed stdout; killing it");
                self.kill_and_reap().await;
                continue;
            }

            if !ready {
                continue;
            }

            let message = HostMessage::ping(seq + 1);
            let mut inner = self.inner.lock().await;
            if let Err(error) = write_message(&mut inner, &message).await {
                eprintln!("[supervisor] cannot ping the sidecar: {}", error.message);
            }
        }
    }

    async fn emit_status(&self) {
        let status = self.status().await;
        if let Err(error) = self.app.emit("sphinx:sidecar-status", status) {
            eprintln!("[supervisor] cannot emit status: {error}");
        }
    }
}

/// Records a restart and reports whether the budget is now exhausted.
///
/// Restarts older than `RESTART_WINDOW` are dropped first, so the budget is
/// "three restarts inside a minute", not "three restarts ever".
fn record_restart(restarts: &mut VecDeque<std::time::Instant>, now: std::time::Instant) -> bool {
    while restarts
        .front()
        .is_some_and(|at| now.duration_since(*at) > RESTART_WINDOW)
    {
        restarts.pop_front();
    }

    restarts.push_back(now);

    restarts.len() >= RESTART_BUDGET
}

/// True when the sidecar has been silent for longer than the heartbeat budget.
fn is_stalled(last: Option<std::time::Instant>, now: std::time::Instant) -> bool {
    last.is_some_and(|at| now.duration_since(at) > HEARTBEAT_TIMEOUT)
}

async fn write_message(inner: &mut Inner, message: &HostMessage<'_>) -> Result<(), WireError> {
    let Some(stdin) = inner.stdin.as_mut() else {
        return Err(WireError::new(
            "sidecar_unavailable",
            "The background service is not running.",
        ));
    };

    let mut line = serde_json::to_string(message)
        .map_err(|error| WireError::new("invalid_message", format!("cannot serialise: {error}")))?;
    line.push('\n');

    stdin
        .write_all(line.as_bytes())
        .await
        .map_err(|error| WireError::new("sidecar_unavailable", format!("write failed: {error}")))?;

    stdin
        .flush()
        .await
        .map_err(|error| WireError::new("sidecar_unavailable", format!("flush failed: {error}")))
}

fn reject_pending(inner: &mut Inner, code: &str) {
    for (id, sender) in inner.pending.drain() {
        let rejected = sender.send(Err(WireError::new(
            code,
            "The background service restarted before the request finished.",
        )));
        if rejected.is_err() {
            eprintln!("[supervisor] request {id} has no waiting caller");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn three_restarts_inside_the_window_exhaust_the_budget() {
        let start = Instant::now();
        let mut restarts = VecDeque::new();

        assert!(!record_restart(&mut restarts, start));
        assert!(!record_restart(
            &mut restarts,
            start + Duration::from_secs(1)
        ));
        assert!(record_restart(
            &mut restarts,
            start + Duration::from_secs(2)
        ));
    }

    #[test]
    fn restarts_outside_the_window_do_not_count() {
        let start = Instant::now();
        let mut restarts = VecDeque::new();

        assert!(!record_restart(&mut restarts, start));
        assert!(!record_restart(
            &mut restarts,
            start + Duration::from_secs(10)
        ));
        // Both earlier restarts have aged out by now, so this one starts a new window.
        assert!(!record_restart(
            &mut restarts,
            start + RESTART_WINDOW + Duration::from_secs(50)
        ));
        assert_eq!(restarts.len(), 1);
    }

    #[test]
    fn a_missing_heartbeat_never_looks_stalled() {
        let now = Instant::now();
        assert!(!is_stalled(None, now));
    }

    #[test]
    fn silence_past_the_timeout_is_stalled() {
        let now = Instant::now();
        assert!(!is_stalled(Some(now), now));
        assert!(!is_stalled(Some(now - HEARTBEAT_TIMEOUT), now));
        assert!(is_stalled(
            Some(now - HEARTBEAT_TIMEOUT - Duration::from_millis(1)),
            now
        ));
    }

    #[test]
    fn queued_deep_link_becomes_a_deep_link_control() {
        let action = StartupAction::DeepLink("sphinx://run?shop=steam&objectId=1".to_string());

        assert!(matches!(
            action.to_host_message(),
            HostMessage::Control {
                action: "deep-link",
                url: Some("sphinx://run?shop=steam&objectId=1"),
                ..
            }
        ));
    }

    #[test]
    fn queued_second_instance_forwards_the_big_picture_flag() {
        let action = StartupAction::SecondInstance {
            url: None,
            force_big_picture: true,
        };

        assert!(matches!(
            action.to_host_message(),
            HostMessage::Control {
                action: "second-instance",
                url: None,
                force_big_picture: Some(true),
                ..
            }
        ));
    }

    #[test]
    fn startup_actions_drain_once_in_arrival_order() {
        let mut pending = vec![
            StartupAction::DeepLink("sphinx://run?shop=steam&objectId=1".to_string()),
            StartupAction::SecondInstance {
                url: None,
                force_big_picture: true,
            },
        ];

        let drained = drain_startup_actions(&mut pending);

        assert_eq!(
            drained,
            vec![
                StartupAction::DeepLink("sphinx://run?shop=steam&objectId=1".to_string()),
                StartupAction::SecondInstance {
                    url: None,
                    force_big_picture: true,
                },
            ]
        );
        assert!(pending.is_empty(), "a drained queue must stay empty");
        assert!(drain_startup_actions(&mut pending).is_empty());
    }

    #[test]
    fn queued_open_big_picture_becomes_an_open_big_picture_control() {
        let action = StartupAction::OpenBigPicture;

        assert!(matches!(
            action.to_host_message(),
            HostMessage::Control {
                action: "open-big-picture",
                url: None,
                force_big_picture: None,
                ..
            }
        ));
    }
}
