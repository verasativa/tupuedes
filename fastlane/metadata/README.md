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

**`android/en-US/images/icon.png`** — 512×512. Left out on purpose rather than
filled with a bad upscale: the largest launcher icon in the repo is the 192×192
at `app/android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png`, and blowing
that up to 512 looks like what it is. Both F-Droid and IzzyOnDroid fall back to
extracting the icon from the APK, so the listing works without it — it just
looks better with a real export from the source artwork.

**More screenshots.** There is exactly one, and it's cardio. Reps has none, and
that's the module the description spends the most words on. `2_reps.jpg` and a
shot of the session summary would do more for the listing than any copy edit.
