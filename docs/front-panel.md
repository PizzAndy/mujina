# Nano 3S front panel

Build and install fb_button, nano3s_ui and mujina-minerd (nano3s feature) together. The panel uses the existing Linux event2 key. Recovery stays on event0.

| Input | Dashboard | Menu |
| --- | --- | --- |
| Tap | Next page | Next item |
| Double | Power target | Previous item |
| Triple | Night on/off | Ignored |
| Hold 1.5 seconds and release | Settings | Open or apply |
| Hold 3 seconds and release | Settings | Back |
| Hold 4 seconds and release | System | Back |

The tap window is 290 ms after release. The ring fills during a hold. Release when the desired action appears. The menu closes after 15 seconds without input. Pool changes and pause/resume require a second hold. Tap at the confirmation screen to cancel.

## Controls

- Power offers Off, 20 to 135 W in 5 W steps and 137 W. Temperature offers Off or 30 to 95 C in 1 C steps. These are firmware command ranges. Actual performance depends on the board, cooling and supply.
- Hashrate offers Off or 0.5 to 6 TH/s in 0.1 steps. Turn this autotuner off before editing power or temperature. A queued command indicates submission only. Check telemetry for the result.
- Pool preset uses the dashboard pool order. Choosing a pool requests 100% allocation for the current run, with other pools as backups. Saved split restores the configured weights. Restarting the daemon or updating pools on the web also replaces the temporary allocation.
- LED effect and level use the existing LED settings. Auto controls its own brightness. Night mode temporarily suppresses normal LEDs and key beeps. It leaves the display, fan and mining targets alone.
- Best Share follows the tuner page and shows the current miner session's highest difficulty. Restarting the daemon clears it.

## Reuse on a filament dryer

Keep fb_hijack/src/panel.rs for key timing and menu navigation. Replace nano_panel.rs with a dryer adapter. Double press can open a material picker. Use the review step for starting a cycle and show material, temperature and duration together before applying. Keep the active cycle independent of menu timeout. The dryer controller owns sensor checks, heater limits and shutdown.

The renderer reads six lines from /tmp/nano_panel (ring percentage, heading, selection, detail, navigation hint, action). The device adapter owns the commands and units. The miner serves /data/userconfig/panel.sock with owner-only permissions.

## Bench checks

Run `rustc --edition 2021 --test fb_hijack/tests/front_panel.rs -o target/panel_tests` and run the resulting executable. Tests use simulated device responses.

On hardware, check press and release events, ring timing, menu cancellation, screen restoration, status after each queued change, and the dashboard pool split after restoring it. Verify the button and miner processes share the socket owner and the firmware emits key-up events.
