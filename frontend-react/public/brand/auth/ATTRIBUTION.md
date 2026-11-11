# Sub2Video entrance media

## Authentication brand film — 2026-10-08

`creator-studio-loop.mp4` and `creator-studio-poster.jpg` are the user-supplied anime creator/studio brand media used on the homepage, login and registration pages. They are promotional imagery, not a customer result or evidence of supplier delivery. The user provided `D:\download\pictures\sub2video\login_demo.mp4`; the original has not been modified. This entry records provenance and processing, not an independent verification of its generation service or licensing terms. The coast footage's author and CC BY license below do not apply to this media.

| Property | Source | Web version |
| --- | --- | --- |
| Size | 5,464,548 bytes | 2,064,807 bytes |
| Dimensions | 1344 × 768 | 1344 × 768 |
| Frame rate / duration | 24 fps / 10.125 s | 24 fps / 9.625 s |
| Audio | Source contains audio | No audio track |
| Encoding | H.264 source MP4 | H.264, CRF 22, yuv420p, faststart |

The web loop includes a 12-frame (0.5-second) cosine crossfade between the original tail and head. Its start is shifted to an open-eye pose, so the playback boundary joins consecutive source frames. The crossfade is inside the clip at approximately 7.125–7.625 seconds; slight blending in hair, face and hand remains visible in a still. This reduces the abrupt original jump but is not a claim of a perfect seamless loop. The poster is the first decoded frame of the final loop, saved as JPEG quality 90 (218,311 bytes).

SHA-256:

- Source: `c4d1be91dc1abdf261af57cc92ddbcab93e0c381c12e9abb628c750841872d53`
- Web MP4: `4ecc7aca13fdb3a6cd2079c94632250ff958138f0c0ffcaf788e8833765b5838`
- Poster: `3ab4555bf085d34c758d698ce5947f9c8e2f2555f5d0292cbb193b7464abefd9`

The historical Vue entrances have no visible media attribution caption; provenance stays in this document. Their desktop cover positioning was 58% horizontally, and screens below 1024px used 30% to retain the creator's face. That implementation allowed small-screen visitors to opt into muted inline playback. The active React authentication behavior is documented in the 2026-11-11 showcase entry below. These are intentional, self-hosted product assets, not temporary build output.

## Homepage material illustration — 2026-10-09

`creator-studio-last.jpg` is a JPEG conversion of the user-supplied `D:/download/pictures/sub2video/尾帧.png`, originally prepared for the approved homepage prototype. It is used with the existing poster to illustrate first/last-frame and reference-image inputs. The source was not modified. It is brand reference material, not a delivered customer video; its rights are not covered by the historical coast footage license.

- Size: 332,931 bytes.
- SHA-256: `3b13d72f4f0c736cea0e3e5b6cf2ac449865aa36c6844d37a762baa062758324`.
- Self-hosted; loaded lazily inside the mode illustration. No new external media service or font CDN.

## Historical coast footage retained on disk

`iceland-coast.webm` and its poster `iceland-coast.jpg` show **Ocean waves at Lækjavik beach, Iceland**, filmed by **Alexander Grebenkov** on 2019-07-11.

- Source: https://commons.wikimedia.org/wiki/File:Ocean_waves_at_L%C3%A6kjavik_beach,_Iceland.webm
- License: [Creative Commons Attribution 3.0](https://creativecommons.org/licenses/by/3.0/)
- Retrieved and license metadata checked: 2026-09-26, Wikimedia Commons image/video information API.
- Original file: 2,206,099 bytes, 1920 × 1080, approximately 8.66 seconds, VP9/Opus WebM.
- Poster: Wikimedia's 1280px video thumbnail.

The video bytes are unchanged. This is licensed live-action reference footage, **not a Sub2Video-generated result or customer work**. No endorsement by the author is implied. It is no longer the homepage or authentication background. Its source and license remain here for provenance and historical references.

The historical coast files are retained; if reused on a visible surface, restore their source/license credit. Do not assign their license to the anime brand media above.


## Authentication showcase — 2026-11-11

The earlier React login and management login shared a larger left-side showcase. It combined the existing user-supplied `creator-studio-loop.mp4` (unchanged SHA-256 above) with three original promotional illustrations generated using the built-in image_gen tool on 2026-11-11. The official Xiaoyunque login was inspected for layout and motion reference only; none of its images, video, branding or copy was copied.

The new images depict an original friendly studio robot, a fantasy floating island and a rainy city street. They are decorative brand illustrations, not customer work, not actual supplier output and not evidence of a particular generation model. Still images have no fake play controls. The only playable tile is the real user-supplied film, with a 44px play/pause control.

| Asset | Dimensions | Bytes | SHA-256 |
| --- | --- | --- | --- |
| `showcase/robot-v1.png` | 1122 × 1402 | 2088106 | `580497f903524b1178d136dcfe4f36d26ce1f5ebb9411f368decaa8dec9b33cd` |
| `showcase/fantasy-v1.png` | 1672 × 941 | 2943204 | `c3484f854f19fd8a28b456c73332e53a03b19083a538656070419702fe5672c9` |
| `showcase/city-v1.png` | 1672 × 941 | 2942349 | `b9e42786ce06248d0e9f83de6239c6f5e325941f6ae3cfcc839b3587ab2cb483` |

Media is not mounted below 1024px. Reduced-motion and data-saving preferences start with the poster; manual playback remains possible. Hidden pages pause; failed playback does not hide or block the authentication form. The earlier showcase kept the film's 7:4 composition in a full-width tile, with the robot and two landscape images below. No additional promotional microcopy or customer claims are shown.

## Authentication fullscreen refinement — 2026-11-11

The first fullscreen revision used the same unchanged film and poster as a full-viewport cover background, with the three unchanged original stills in a compact lower-left card strip. The form is a solid foreground card on the right. The background may crop to the viewport while retaining the subject; the original media files are unchanged. No new generated assets, external media service, copied reference-site assets or promotional copy were added.

## Authentication background simplification — 2026-11-11

At the user's request, the active entrance removes the three lower-left stills and all visible play/pause controls. The original illustration files remain on disk for provenance but are not mounted or requested by authentication pages. The fullscreen film and poster bytes are unchanged; this revision does not generate, replace or smooth video. New video production is deferred until the user requests it later.

Desktop playback is muted and looping when motion and data-saving preferences allow it. Reduced-motion or data-saving preferences show only the poster, without manual playback. Below 1024px the media is not mounted. Hidden pages pause, eligible visible pages resume, and playback failures retain the poster without blocking the form.
