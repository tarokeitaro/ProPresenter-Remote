# ProPresenter Remote

A web remote for ProPresenter 7, built for running a service: song list,
group chips, slide grid, live lyrics and thumbnail. Anything with a browser on
the same network can drive it, phone, tablet or laptop.

Everything ships as one static page in `docs/`. The browser talks to
ProPresenter directly, so there is no backend to run.

## Screenshots

Wide screens get two panes: what you are reading on the left, what you touch on
the right. A phone gets the same controls in one column.

![Tablet and desktop: preview, current slide and playlist on the left, song and
slide controls with group chips and the lyric grid on the
right](docs/screenshot-wide.webp)

![Phone: preview, current slide, next lyric and the control buttons stacked in
one column](docs/screenshot-phone.webp)

## Run it

Any web server works. From a local machine:

```sh
python3 -m http.server 8080 --directory docs
```

Then open `http://<that machine's IP>:8080` on whatever you are operating from.

To publish it instead: push the repo and set **Settings > Pages > Source** to
the `main` branch, folder `/docs`.

On first open, enter the ProPresenter machine's IP and port (56386 by default).
User and password are optional and only needed if the instance asks for them.
The settings are saved in the browser, so a refresh is safe.

Enable ProPresenter's API first: **Preferences > Network**, tick *Enable
Network*, and note the port.

## Browser support

Serving the page over **HTTPS** (GitHub Pages) means the browser must be allowed
to reach a plain-HTTP address on your network. Chromium 142+ asks for this with
a *Local Network Access* prompt; allow it once.

**iPhone and iPad cannot do this**, including Chrome, because App Store rules
require every iOS browser to use WebKit, which has no such permission. The page
says so when it detects an unsupported browser. Serving over plain HTTP from a
local machine works everywhere.

## Development

`docs/index.html` is the whole app: hand-edited, no build step.

```sh
node test-frames.mjs
```

The tests are assert-based and need no framework. They cover the streaming
frame parser and lock in behaviour that was expensive to get right, including
accessibility and the two-tap guard on destructive controls.

## Notes

- **Clear Slide, Clear Media and Forget connection take two taps.** A mis-tap
  during a service would blank the congregation's screen.
- **Tapping a song does not put it on screen.** It loads the song so you can
  pick the starting verse; a group chip is the deliberate second tap.
- **Prev/Next stay inside the current song.** They act on the active
  presentation, not the playlist cursor, which lags after jumping songs.
- **The API exposes no arrangement**, so the slide grid follows library order
  and can mis-target under a custom arrangement.

## License

MIT. See [LICENSE](LICENSE).
