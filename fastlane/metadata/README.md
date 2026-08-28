# Store metadata

Fastlane layout, which is what F-Droid and IzzyOnDroid read to build a listing.
Everything here is plain text and versioned with the code, so a release never
depends on someone remembering to update a web form.

```
android/<locale>/title.txt               ≤ 50 chars
android/<locale>/short_description.txt   ≤ 80 chars
android/<locale>/full_description.txt    ≤ 4000 chars
android/<locale>/changelogs/<code>.txt   one per versionCode — 20260800 is 2026.8.0
android/en-US/images/phoneScreenshots/   1_*.jpg, 2_*.jpg …
```

`en-US` is the fallback locale: anything `es` doesn't define is taken from
there, which is why the screenshots live under `en-US` only.

**A new changelog file per release.** The name is the `versionCode`, which
`app/scripts/version.mjs` derives as `YYYYMMNN` — run `npm run version:bump`
and name the file after the number it prints.

## What's still missing

**A screenshot of reps.** There are three — the module menu, cardio mid-set,
and cardio warming up — and all of them are cardio or navigation. Reps is the
module the description spends the most words on and it has no picture. A shot
of the counter running and one of the session summary would do more for the
listing than any copy edit.

**The icon is composed, not exported.** `android/en-US/images/icon.png` is the
adaptive icon rebuilt at 512×512: the `#0E0F12` background from
`ic_launcher_background.xml` under the 432×432 `mipmap-xxxhdpi` foreground,
scaled up 18%. It holds up at listing size, but if the source artwork ever
turns up, re-export it at 512 and overwrite the file.

**The screenshots are in Spanish, under `en-US`.** That locale is the fallback,
so they serve both listings. Taking an English set is only worth it if the app
itself gets an English UI.
