use super::{panel::*, *};
#[cfg(not(test))]
use std::os::unix::net::UnixStream;
#[cfg(not(test))]
fn request(cmd: &str) -> String {
    fn call(cmd: &str) -> std::io::Result<String> {
        let mut s = UnixStream::connect("/data/userconfig/panel.sock")?;
        s.set_read_timeout(Some(Duration::from_millis(800)))?;
        s.write_all(cmd.as_bytes())?;
        s.shutdown(std::net::Shutdown::Write)?;
        let mut out = String::new();
        s.take(2048).read_to_string(&mut out)?;
        Ok(out)
    }
    call(cmd)
        .ok()
        .filter(|x| !x.is_empty())
        .unwrap_or_else(|| "Miner offline".into())
}
const ROOT: [&str; 9] = [
    "Power",
    "Temperature",
    "Hashrate",
    "Pool preset",
    "LED effect",
    "LED level",
    "Night mode",
    "System",
    "Exit",
];
const KEYS: [&str; 8] = [
    "power",
    "temp",
    "rate",
    "pool",
    "effect",
    "brightness",
    "night",
    "system",
];
const FILE: &str = "/tmp/nano_panel";
#[derive(Default)]
pub struct Screen {
    menu: Menu,
    root: usize,
    editing: bool,
    values: Vec<String>,
    note: String,
    toast: String,
    pub quiet: bool,
    previous: String,
}
fn labels(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| s.to_string()).collect()
}
impl Screen {
    pub fn sync_quiet(&mut self) {
        self.quiet = request("current").split_whitespace().nth(5) == Some("true");
    }
    pub fn home(&self) -> bool {
        self.menu.items.is_empty()
    }
    pub fn clear(&mut self) {
        self.editing = false;
        self.menu = Menu::default();
        self.toast.clear();
        self.previous.clear();
        #[cfg(not(test))]
        let _ = fs::remove_file(FILE);
    }
    fn main_menu(&mut self, pos: usize) {
        self.editing = false;
        self.menu = Menu {
            items: labels(&ROOT),
            pos,
            confirm: false,
        };
    }
    fn open(&mut self, i: usize) {
        self.root = i;
        let state = request("current");
        let fields: Vec<_> = state.split_whitespace().collect();
        if fields.len() != 6 {
            self.toast = "Miner offline".into();
            return;
        }
        self.quiet = fields[5] == "true";
        self.values.clear();
        self.note.clear();
        let mut items = vec![];
        let mut pos = 0;
        match i {
            0..=2 => {
                if i < 2 && fields[2] != "0" {
                    self.toast = "Turn TH/s off".into();
                    return;
                }
                let (lo, hi, step, unit) = match i {
                    0 => (20, 135, 5, "W"),
                    1 => (30, 95, 1, "C"),
                    _ => (5, 60, 1, "TH/s"),
                };
                let scale = if i == 2 { 10. } else { 1. };
                let current = fields[i].parse::<f64>().unwrap_or_default();
                let mut choices: Vec<_> = (lo..=hi).step_by(step).collect();
                if i == 0 {
                    choices.push(137)
                }
                choices.insert(0, 0);
                let mut nearest = f64::MAX;
                for v in choices {
                    let f = v as f64 / scale;
                    if (f - current).abs() < nearest {
                        pos = items.len();
                        nearest = (f - current).abs()
                    }
                    self.values.push(v.to_string());
                    items.push(if v == 0 {
                        "Off".into()
                    } else {
                        format!("{f} {unit}")
                    });
                }
                self.note = if i == 2 {
                    "Overrides W and C".into()
                } else if current == 0. {
                    "Saved: Off".into()
                } else {
                    format!("Saved: {current} {unit}")
                };
            }
            3 => {
                let reply = request("pools");
                if !reply.starts_with("Saved split\n") {
                    self.toast = reply;
                    return;
                }
                items = reply.lines().map(str::to_owned).collect();
                self.values = (0..items.len()).map(|n| n.to_string()).collect();
            }
            4 => {
                items = labels(&[
                    "auto", "off", "solid", "breathe", "rainbow", "blink", "chase", "scanner",
                ]);
                pos = items.iter().position(|s| s == fields[3]).unwrap_or(0);
                self.values = items.clone();
                self.note = format!("Set: {}", fields[3]);
            }
            5 => {
                items = labels(&["10%", "25%", "50%", "75%", "100%"]);
                self.values = labels(&["26", "64", "128", "191", "255"]);
                pos = self.values.iter().position(|s| s == fields[4]).unwrap_or(2);
                self.note = "Manual effects".into();
            }
            6 => {
                items = labels(&["Night on", "Night off"]);
                self.values = labels(&["on", "off"]);
                pos = self.quiet as usize;
                self.note = "LEDs and sound".into();
            }
            7 => {
                items = labels(&["Pause mining", "Resume mining"]);
                self.values = labels(&["0", "1"]);
            }
            _ => {
                self.clear();
                return;
            }
        }
        self.menu = Menu {
            items,
            pos,
            confirm: false,
        };
        self.editing = true;
    }
    pub fn act(&mut self, g: Gesture) {
        use Gesture::*;
        self.toast.clear();
        if self.home() {
            match g {
                Next => toggle_page(),
                Previous => self.open(0),
                Select => self.main_menu(0),
                Back => self.open(7),
                Triple => {
                    let state = request("current");
                    match state.split_whitespace().nth(5) {
                        Some("true") => self.night(false),
                        Some("false") => self.night(true),
                        _ => self.toast = "Miner offline".into(),
                    }
                }
            }
            return;
        }
        match self
            .menu
            .navigate(g, self.editing && matches!(self.root, 3 | 7))
        {
            Action::Stay => {}
            Action::Cancel if self.editing => self.main_menu(self.root),
            Action::Cancel => self.clear(),
            Action::Apply(8) if !self.editing => self.clear(),
            Action::Apply(i) if !self.editing => self.open(i),
            Action::Apply(i) => {
                let cmd = format!("{} {}", KEYS[self.root], self.values[i]);
                self.clear();
                if self.root == 6 {
                    self.night(i == 0)
                } else {
                    self.toast = request(&cmd)
                }
            }
        }
    }
    fn night(&mut self, on: bool) {
        self.toast = request(if on { "night on" } else { "night off" });
        if self.toast.starts_with("Night ") {
            self.quiet = on
        }
    }
    pub fn draw(&mut self, held: u64, idle: u64) {
        if idle >= 15000 && held == 0 {
            self.clear();
            return;
        }
        if idle > 1800 {
            self.toast.clear()
        }
        let home = self.home();
        if home && held < 300 && self.toast.is_empty() {
            if !self.previous.is_empty() {
                self.clear()
            }
            return;
        }
        let m = &self.menu;
        let mut title = "SETTINGS";
        let mut value = if home {
            "Hold to open"
        } else {
            &m.items[m.pos]
        };
        let mut note = String::new();
        let mut hint = "Tap next / 2x prev";
        let mut action = "Hold to open";
        let mut progress = (m.pos + 1) * 100 / m.items.len().max(1);
        if !home && self.editing {
            title = ROOT[self.root];
            note = if self.root == 3 {
                if m.pos == 0 {
                    "Restore weights"
                } else {
                    "100% this run"
                }
                .into()
            } else {
                self.note.clone()
            };
            action = "Hold to apply";
            if matches!(self.root, 3 | 7) {
                action = "Hold to review"
            }
            if m.confirm {
                title = "CONFIRM";
                hint = "Tap to cancel";
                action = "Hold to apply"
            }
        }
        if !self.toast.is_empty() {
            title = "PANEL";
            value = &self.toast;
            hint = "";
            action = "";
            note.clear()
        }
        if held >= 300 {
            let back = back_ms(home);
            if home {
                value = if held >= back { "System" } else { "Settings" }
            }
            hint = if home {
                "4s for system"
            } else {
                "3s to go back"
            };
            action = if held >= back {
                if home {
                    "Release to open"
                } else {
                    "Release to cancel"
                }
            } else if held >= 1500 {
                "Release now"
            } else {
                "Keep holding"
            };
            progress = if held < 1500 {
                (held * 100 / 1500) as usize
            } else {
                100
            };
        }
        let data = format!("{progress}\n{title}\n{value}\n{note}\n{hint}\n{action}\n");
        if data != self.previous
            && fs::write("/tmp/nano_panel.new", &data)
                .and_then(|_| fs::rename("/tmp/nano_panel.new", FILE))
                .is_ok()
        {
            self.previous = data
        }
    }
}

#[cfg(test)]
fn request(cmd: &str) -> String {
    match cmd {
        "current" => "100 65 0 auto 128 false",
        "pools" => "Saved split\n1 example.org",
        "pool 1" => "Switch queued",
        "power 105" => "Request queued",
        "night on" => "Night on",
        _ => panic!("Unexpected command: {cmd}"),
    }
    .into()
}
#[cfg(test)]
mod tests {
    use super::*;
    use Gesture::*;
    #[test]
    fn double_opens_without_applying() {
        let mut s = Screen::default();
        s.act(Previous);
        assert_eq!(s.menu.items[s.menu.pos], "100 W");
        s.act(Next);
        s.act(Select);
        assert!(s.home());
        assert_eq!(s.toast, "Request queued");
    }
    #[test]
    fn pool_requires_second_hold() {
        let mut s = Screen::default();
        s.act(Select);
        for _ in 0..3 {
            s.act(Next)
        }
        s.act(Select);
        s.act(Next);
        s.act(Select);
        assert!(s.menu.confirm);
        s.act(Next);
        assert!(!s.menu.confirm);
        s.act(Select);
        s.act(Select);
        assert_eq!(s.toast, "Switch queued");
    }
    #[test]
    fn timeout_discards_edits() {
        let mut s = Screen::default();
        s.act(Back);
        s.act(Select);
        assert!(s.menu.confirm);
        s.draw(0, 15000);
        assert!(s.home());
        assert!(s.toast.is_empty());
    }
    #[test]
    fn quiet_shortcut() {
        let mut s = Screen::default();
        s.act(Triple);
        assert!(s.quiet && s.home())
    }
}
