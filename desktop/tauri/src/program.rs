//! The dashboard's own program (node and its files, in the folder "app" beside this one) and what is asked of it over its port.
use serde_json::Value;
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub struct Program {
    child: Child,
    said: Arc<Mutex<VecDeque<String>>>,
    _ends_with_us: Option<job::Job>,
}

impl Program {
    pub fn start(folder: &Path) -> Result<Program, String> {
        let node = folder.join(if cfg!(windows) { "node.exe" } else { "node" });
        let mut command = Command::new(&node);
        command.arg("--disable-warning=ExperimentalWarning").arg(folder.join("desktop.mjs")).current_dir(folder);
        // On a Mac it ends when its input does, which is when this program ends, also by force (app/desktop.mjs)
        command.stdin(if cfg!(windows) { Stdio::null() } else { Stdio::piped() }).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
        }
        let mut child = command.spawn().map_err(|e| format!("{} could not be started: {e}", node.display()))?;
        let said = Arc::new(Mutex::new(VecDeque::new()));
        listen(child.stdout.take(), &said);
        listen(child.stderr.take(), &said);
        let job = job::Job::holding(&child);
        Ok(Program { child, said, _ends_with_us: job })
    }

    /// How it ended, or None while it runs. It ends by itself, well, when another one already serves the dashboard.
    pub fn ended(&mut self) -> Option<bool> {
        self.child.try_wait().ok().flatten().map(|status| status.success())
    }

    /// The last lines it wrote, for when it stops.
    pub fn said(&self) -> String {
        self.said.lock().unwrap().iter().cloned().collect::<Vec<_>>().join("\n")
    }
}

impl Drop for Program {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn listen(stream: Option<impl Read + Send + 'static>, said: &Arc<Mutex<VecDeque<String>>>) {
    let (Some(stream), said) = (stream, said.clone()) else { return };
    std::thread::spawn(move || {
        for line in BufReader::new(stream).split(b'\n').map_while(Result::ok) {
            let line = String::from_utf8_lossy(&line).trim().to_string();
            if line.is_empty() {
                continue;
            }
            let mut said = said.lock().unwrap();
            said.push_back(line);
            if said.len() > 8 {
                said.pop_front();
            }
        }
    });
}

/// Windows ends what is in a job when the job closes, so nothing is left behind even when this program is ended by force.
#[cfg(windows)]
mod job {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::*;

    pub struct Job(HANDLE);
    unsafe impl Send for Job {}

    impl Job {
        pub fn holding(child: &std::process::Child) -> Option<Job> {
            unsafe {
                let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if handle.is_null() {
                    return None;
                }
                let job = Job(handle);
                let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                // What the program itself starts is not held: the background one, started when you turn real-time alerts on, must stay
                limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
                let size = std::mem::size_of_val(&limits) as u32;
                let set = SetInformationJobObject(handle, JobObjectExtendedLimitInformation, &limits as *const _ as *const _, size);
                (set != 0 && AssignProcessToJobObject(handle, child.as_raw_handle() as HANDLE) != 0).then_some(job)
            }
        }
    }
    impl Drop for Job {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }
}
#[cfg(not(windows))]
mod job {
    pub struct Job;
    impl Job {
        pub fn holding(_: &std::process::Child) -> Option<Job> {
            None // its input closes instead
        }
    }
}

// ---------- Over its port ----------

/// What answers on the dashboard's port.
#[derive(Debug, PartialEq)]
pub enum Answer {
    Tray(Value),
    /// A Kaution from before it could tell this app anything: only its dashboard can be shown.
    Older,
    Nobody,
}

pub struct Port {
    number: u16,
    agent: ureq::Agent,
}

impl Port {
    pub fn new(number: u16) -> Port {
        let agent = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(10))).proxy(None).build().into();
        Port { number, agent }
    }

    /// The dashboard's address, as the browser has it.
    pub fn page(&self, place: &str) -> String {
        format!("http://localhost:{}/{place}", self.number)
    }

    fn get(&self, path: &str) -> Result<Value, ureq::Error> {
        self.agent.get(format!("http://127.0.0.1:{}{path}", self.number)).call()?.body_mut().read_json()
    }

    pub fn ask(&self) -> Answer {
        match self.get("/api/tray") {
            Ok(tray) if tray["alerts"].is_array() => Answer::Tray(tray),
            Err(ureq::Error::StatusCode(404)) if self.get("/api/meta").is_ok_and(|m| m["device"].is_string()) => Answer::Older,
            _ => Answer::Nobody,
        }
    }

    pub fn post(&self, path: &str, body: Value) -> Result<(), String> {
        let sent = self.agent.post(format!("http://127.0.0.1:{}{path}", self.number)).header("x-kaution", "1").send_json(body);
        sent.map(|_| ()).map_err(|e| e.to_string())
    }
}

// ---------- Where your things are ----------

pub fn port_number() -> u16 {
    std::env::var("KAUTION_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(4747)
}

/// The folder of Kaution's own database: another one set by hand is another Kaution, apart from yours.
pub fn records() -> (PathBuf, bool) {
    match std::env::var("KAUTION_DB").ok().filter(|f| !f.is_empty()) {
        Some(file) => (Path::new(&file).parent().unwrap_or(Path::new(".")).to_path_buf(), true),
        None => (std::env::home_dir().unwrap_or_default().join(".kaution"), false),
    }
}
