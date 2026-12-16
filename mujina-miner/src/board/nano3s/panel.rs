//! Local panel only. No network endpoint or credentials in display data.
use super::{
    LED_OVERRIDE, MUJINA_CONTROL_FILE, load_tuning, write_autotune_hashrate_command,
    write_led_command, write_pause_command, write_power_target_command, write_temp_target_command,
};
use crate::pool_config::{self, PoolEntry};
use std::{
    io::{Read, Write},
    os::unix::{fs::PermissionsExt, net::UnixListener},
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tokio::sync::mpsc::Sender;
pub(super) static NIGHT: AtomicBool = AtomicBool::new(false);
const SOCKET: &str = "/data/userconfig/panel.sock";

pub(crate) fn start(tx: Sender<Vec<PoolEntry>>) {
    std::thread::spawn(move || {
        if let Err(e) = serve(tx) {
            eprintln!("Panel unavailable: {e}");
        }
    });
}
fn serve(tx: Sender<Vec<PoolEntry>>) -> std::io::Result<()> {
    let _ = std::fs::remove_file(SOCKET);
    let listener = UnixListener::bind(SOCKET)?;
    std::fs::set_permissions(SOCKET, std::fs::Permissions::from_mode(0o600))?;
    let mut snapshot = Vec::new();
    for mut stream in listener.incoming().flatten() {
        let limit = Some(Duration::from_millis(500));
        if stream.set_read_timeout(limit).is_err() || stream.set_write_timeout(limit).is_err() {
            continue;
        }
        let mut line = String::new();
        if (&stream).take(64).read_to_string(&mut line).is_err() {
            continue;
        }
        let reply = handle(&line, &tx, &mut snapshot).unwrap_or_else(|msg| msg.into());
        let _ = stream.write_all(reply.as_bytes());
    }
    Ok(())
}
fn handle(
    line: &str,
    tx: &Sender<Vec<PoolEntry>>,
    snapshot: &mut Vec<PoolEntry>,
) -> Result<String, &'static str> {
    let (key, val) = line.split_once(' ').unwrap_or((line, ""));
    if key == "night" {
        let on = match val {
            "on" => true,
            "off" => false,
            _ => return Err("Invalid"),
        };
        NIGHT.store(on, Ordering::Relaxed);
        return Ok(if on { "Night on" } else { "Night off" }.into());
    }
    if key == "pools" {
        *snapshot = pool_config::effective_pools();
        pool_config::validate(snapshot).map_err(|_| "Check pools")?;
        let mut out = String::from("Saved split");
        for (i, p) in snapshot.iter().enumerate() {
            let host = p
                .url
                .split("://")
                .last()
                .unwrap_or("")
                .split('/')
                .next()
                .unwrap_or("")
                .rsplit('@')
                .next()
                .unwrap_or("");
            let short: String = host
                .chars()
                .filter(|c| c.is_ascii_graphic())
                .take(18)
                .collect();
            out.push_str(&format!("\n{} {}", i + 1, short));
        }
        return Ok(out);
    }
    if key == "pool" {
        let mut pools = pool_config::effective_pools();
        if pools.is_empty() || &pools != snapshot {
            return Err("Reopen pools");
        }
        let id = val.parse::<usize>().map_err(|_| "Invalid")?;
        if id > pools.len() {
            return Err("Invalid");
        }
        if id > 0 {
            for (i, p) in pools.iter_mut().enumerate() {
                p.weight = if i + 1 == id { 100 } else { 0 };
            }
        }
        pool_config::validate(&pools).map_err(|_| "Check pools")?;
        tx.try_send(pools).map_err(|_| "Pool busy")?;
        return Ok("Switch queued".into());
    }
    if key == "current" {
        let cfg = load_tuning();
        let led = LED_OVERRIDE.lock().unwrap_or_else(|e| e.into_inner());
        return Ok(format!(
            "{} {} {} {} {} {}",
            cfg.power_target_w.unwrap_or_default(),
            cfg.temp_target_c.unwrap_or_default(),
            cfg.autotune_hashrate_target_ths.unwrap_or_default(),
            led.effect.as_str(),
            led.brightness,
            NIGHT.load(Ordering::Relaxed)
        ));
    }
    let num = val.parse::<u8>().ok();
    if key == "effect" || key == "brightness" {
        let (effect, b) = if key == "effect" {
            (Some(val.to_owned()), None)
        } else {
            (None, Some(num.ok_or("Invalid")?))
        };
        write_led_command(effect, None, b, None).map_err(|_| "LED error")?;
        return Ok("LED updated".into());
    }
    if std::fs::metadata(MUJINA_CONTROL_FILE).is_ok_and(|m| m.len() > 0) {
        return Err("Miner busy");
    }
    if matches!(key, "power" | "temp") && load_tuning().autotune_hashrate_target_ths.is_some() {
        return Err("Turn TH/s off");
    }
    let target = num.filter(|v| *v != 0).map(f64::from);
    match (key, num) {
        ("power", Some(0 | 20..=137)) => write_power_target_command(target),
        ("temp", Some(0 | 30..=95)) => write_temp_target_command(target),
        ("rate", Some(0 | 5..=60)) => write_autotune_hashrate_command(target.map(|v| v / 10.)),
        ("system", Some(n @ 0..=1)) => write_pause_command(n == 0),
        _ => return Err("Invalid"),
    }
    .map_err(|_| "Write failed")?;
    Ok("Request queued".into())
}
