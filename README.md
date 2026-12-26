# Philips Air for Homebridge 2

> **Unofficial fork.** This is a modified version of
> [homebridge-philips-air](https://github.com/NikDevx/homebridge-philips-air)
> by Nik_Dev and David Maher, based on version 3.5.2. It is maintained separately
> and is not endorsed by the original authors or by Philips. Please do not report
> problems with this fork to the original project.

HomeKit-only beta for Node.js 26 and Homebridge 2.6.x or newer 2.x.
The plugin talks to local Philips purifiers using Node.js. No Python, command-line
utilities or cloud credentials are required.

## Installation

Back up Homebridge first. Install the local package in the same npm environment
as Homebridge, then restart Homebridge. The fork keeps the original package name
for now, so it replaces the original plugin and keeps your settings.

`homebridge-philips-air` on npm is the original plugin, not this fork. Installing
or updating it from npm or the Homebridge UI can replace the fork.

```sh
npm install -g ./homebridge-philips-air-4.0.0-beta.11.tgz
```

For development, use Node 26 and run `npm ci`, `npm test` and `npm pack`.
Tests use local UDP sockets and a simulated HTTP peer.

## Configuration

Add this entry to the Homebridge `platforms` array. Existing installations can
keep the `philipsAir` platform and device IPs to preserve HomeKit identities.

```json
{
  "platform": "philipsAir",
  "name": "Philips Air",
  "timeout_seconds": 5,
  "devices": [
    {
      "name": "Bedroom Air",
      "id": "bedroom",
      "ip": "192.168.1.55",
      "protocol": "coap",
      "polling": 60,
      "sleep_speed": true
    }
  ]
}
```

Use a reserved IPv4 address per device. Choose the protocol the model supports.
HTTP uses port 80. The old `http_legacy` option now uses the same Node HTTP client.
Encrypted `coap` and experimental `plain_coap` use UDP 5683. The plain client
requires an already responsive device. It does not send the legacy ICMP wake-up
sequence. Use only on a trusted local network.

This beta targets the original Philips fields including `pwr`, `om`, `mode`,
`iaql` and `pm25`. Models using only newer numeric field names are unsupported.
No physical models have been verified with this beta.

## HomeKit display and upgrades

Each IP has one accessory with Air Purifier as its primary service. Humidifier,
Humidity Sensor and Air Quality Sensor share that accessory. Apple Home may
show separate controls or room summaries. There are no temperature services,
lights, switches or automations.

Keep the same IPs and protocols to reuse cached accessories. Previous optional
service flags are ignored. Humidification and both sensors are enabled by
default for the AC2729 and AC3829/10. Removed services may need to be removed
from existing scenes.

Turning humidification on requests power and combined mode. Turning it off
selects purification only. Changing the target sends only the humidity setting
(40, 50, 60 or 70 percent), except zero, which selects purification only. Water reports empty or available, not tank volume.
Humidifying versus idle is inferred from power, mode, water and humidity.
Air quality uses the shared PM2.5 scale below. PM2.5 is reported
separately. Readings depend on the fields returned by the device.

Use sleep_speed for models with sleep as the lowest speed. The legacy
allergic_func option selects allergy mode when leaving automatic mode.
Polling defaults to 60 seconds. Writes trigger a follow-up read after one second.

## Version 4 beta 11

Marks the project as a fork. The plugin code is the same as in beta 10.

## Version 4 beta 10

- CoAP requests are sent again after 1, 3, 7 and 15 seconds without a reply,
  within `timeout_seconds`. Earlier copies can still be answered.
- Readings stay available until three status reads in a row have failed.
  Failed or refused commands no longer mark the purifier offline.
- Fan speed stays readable in sleep and automatic modes. A speed the slider
  cannot show keeps the last known step, or the lowest step after a restart.
- The sleep step sends mode `S` instead of `M`. This follows the Home Assistant
  integration for the AC2729 and AC3829 and has not been tested on hardware.
- Commands may use all of `timeout_seconds`.
- Humidity values from version 3 scenes work again: 25, 50, 75 and 100 select
  40, 50, 60 and 70 percent. Zero turns humidification off. The slider now runs
  from 0 to 100. Other values select the nearest supported target.
- A saved fan speed in a scene no longer cancels Auto. A saved speed of zero
  no longer turns off a purifier that the same scene turns on or sets to Auto.

### Preserve existing accessories

Back up Homebridge. Give each device a unique stable ID such as `bedroom`
or `living-room` while it still has its **old address**. Save and restart
Homebridge once. Later address changes can reuse the same UUID as long as
you keep the stable ID and accessory cache. The ID is a user-selected label,
not a hardware identifier. With no ID, reserve the device address in DHCP.

### Connection checks

In the plugin settings, save the device list and reopen settings. **Test
connection** reads the selected device. **Detect protocol** tries the saved
protocol first and then the other transports at that address. Choose the
reported protocol in the form and save. These checks do not change appliance
settings or discover addresses. A read may briefly interrupt an existing
device session. No account is needed.

### Optional features

- Encrypted CoAP uses live updates unless `observe` is false. If no update
  arrives within the configured polling interval, polling takes over for five
  minutes. HTTP and plain CoAP always poll.
- Set `filters` to true for linked pre-filter, HEPA, carbon and wick indicators.
  A reported zero remaining hours means attention is due. No percentages are
  guessed. Unsupported values are unavailable. HTTP requests filter data
  hourly. Other protocols use fields in status messages. Apple Home may hide
  linked indicators or display them separately.
- To isolate the plugin, enable a child bridge in Homebridge UI. Changing
  bridges can require pairing again. Existing bridge settings are left alone.

### Timing and development

HomeKit writes interrupt background requests. Pending speed or humidity
adjustments are combined over 90 ms. Transport timeouts default to 5 seconds.
Writes may use the whole timeout including queue time. Homebridge can log slow
requests after 3 seconds, and Apple Home may show an error on longer timeouts
although the command still completes. A timeout cannot undo a command
already received by a device.

Tests need local UDP sockets, including loopback port 5683 for the settings
server test. They exercise simulated devices, cache migration, offline
recovery and a simulated day of polling. Real firmware can differ.

## Air quality for both models

The plugin uses the AC2729 manual's PM2.5 bands (printed page 6) for both devices.
The old model setting is ignored. Apple Home receives the measured concentration
separately. When PM2.5 is missing or invalid, only the rating falls back to the
AC3829 manual's Indoor Allergen Index (IAI) bands (printed page 9).

| PM2.5 in µg/m³ | Fallback IAI | Philips rating | HomeKit |
|---|---|---|---|
| Up to 12 | 1–3 | Good | Good |
| Above 12 to 35 | 4–6 | Fair | Fair |
| Above 35 to 55 | 7–9 | Poor | Inferior |
| Above 55 | 10–12 | Very poor | Poor |

The AC3829 light can differ from HomeKit because the light uses IAI.
If neither reading is usable the rating is Unknown. Missing data has a
30-second warm-up grace period. A malformed or out-of-range PM2.5 reading
flags a sensor fault even when IAI provides a rating.

Sensor activity and faults reflect data availability and validity. They do
not diagnose broken hardware. A connection failure marks both sensors inactive.
The two native child-lock controls operate the same physical lock. Model,
serial, software and hardware revision are filled in when reported. HTTP
tries the firmware endpoint daily. Missing serial numbers retain the previous
fallback identifier. The accessory UUID remains unchanged.

For optional filter services, percentages require matching remaining and
total hours from the appliance. A positive remainder is shown as at least
1%. No filter reset command is sent. Field names follow the
[Philips Air CoAP field reference](https://github.com/kongo09/philips-airpurifier-coap/blob/master/custom_components/philips_airpurifier_coap/const.py).

The settings screen refreshes local statistics every 10 seconds. Statistics
reset at plugin startup. Update success counts delivered reports versus
delivered reports plus failed status reads. Push notifications count as
reports. Response latency measures polls and initial subscription responses,
excluding the time between push updates. P95 is the 95th percentile.
The plugin writes one latest snapshot per address under the Homebridge
storage folder in homebridge-philips-air. Files contain counters, timings and
connection state, with no keys, serial numbers or raw device payloads.
Old address snapshots may be removed when the plugin is stopped.

Node diagnostics channels are homebridge-philips-air.connection for events
and homebridge-philips-air.applyStatus for synchronous application of a
status report where bounded channels are available.

## Local network and security

Use trusted device addresses and restrict Homebridge settings access to
administrators. The plugin checks saved IPv4 addresses and rejects unspecified,
link-local (169.254/16), multicast and reserved ranges. It still accepts public
unicast and loopback addresses. The configuration is a trust boundary. Use
network rules to restrict outbound traffic if you need a LAN-only guarantee.

Plain CoAP has no transport confidentiality. Prefer encrypted CoAP when the
device supports it. The HTTP client uses the Philips payload protocol over
HTTP and does not provide HTTPS server validation. The diagnostic protocol
check may send a plain CoAP status request when other attempts fail.
Normal operation uses only the configured protocol.

The plugin caps decoded HTTP responses at 64 KiB, pending commands at 12 per
purifier, and simultaneous diagnostics checks at one per address and four
per settings server. New snapshots are owner-only on POSIX. If upgrading,
check permissions on the existing Homebridge storage directory. Keep both
Homebridge and the plugin up to date. The three direct production packages
are pinned to the reviewed versions, so review their updates explicitly.

## Credits and license

- Original plugin: [homebridge-philips-air](https://github.com/NikDevx/homebridge-philips-air),
  copyright 2020 David Maher and Nik_Dev, BSD 2-Clause. See `LICENSE`.
- HTTP protocol parameters: philips-air by David Maher, with code based on
  [py-air-control](https://github.com/rgerganov/py-air-control) by Radoslav Gerganov, MIT.
  See `LICENSE-http`.
- Encrypted CoAP: [air-coap](https://github.com/hazzik/air-coap), MIT.
- Mode reference for the AC2729 and AC3829:
  [philips-airpurifier-coap](https://github.com/kongo09/philips-airpurifier-coap).

To support the original author, see the donation links in the original project.
The changes in this fork were made with the help of AI tools.
