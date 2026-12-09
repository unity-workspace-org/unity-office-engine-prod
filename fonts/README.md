# Engine fonts

This directory is the general, brand-independent font source for the Office
Engine image. `dric/build.sh` copies every `.ttf` and `.ttc` file here into
`/opt/collaboraoffice/share/fonts/truetype`, so every image build — including a
fresh cluster or DR rebuild — contains the full set. The WOPI fonts volume is
no longer the source of truth for these families.

## Fallback set

| Family | Files |
| --- | --- |
| Khmer Digital | `KhmerDigital-Thin.ttf` … `KhmerDigital-Black.ttf` (9 weights) |
| Battambang | `Battambang-Regular.ttf`, `Battambang-Bold.ttf` |
| Kantumruy Pro | `KantumruyPro.ttf`, `KantumruyPro-Italic.ttf` |
| Khmer MN | `Khmer MN.ttc` |
| Khmer Sangam MN | `Khmer Sangam MN.ttf` |
| Khmer OS Muol Light | `KhmerOSMuolLight.ttf` |
| Khmer OS Siemreap | `KhmerOSSiemreap.ttf` |
| Moul | `Moul-Regular.ttf` |
| Siemreap | `Siemreap.ttf` |
| Tacteing | `TacteingA.ttf` |

`99-unity-office-khmer.conf` aliases `Khmer OS Muol` to the shipped `Moul` face
and routes Arial, Calibri, Cambria, Times New Roman, Open Sans, Trebuchet MS,
Caveat, Economica and Caprasimo to Khmer Digital. The generic families
(`sans-serif`, `serif`, `monospace`) are deliberately **not** overridden —
a strong `prefer` there would shadow every installed metric alias and turn all
Latin text into Khmer Digital. `fc_local.conf` keeps the stock metric aliases
(Calibri→Carlito, Cambria→Caladea, Arial→Liberation Sans, …) plus the same
missing-family list. Families that are commonly used in Cambodian documents but
are not shipped (`Khmer OS System`, `Khmer OS Content`, `Khmer OS Battambang`,
`Limon S1`, `Limon S2`) are routed to Khmer Digital so they still render when a
file could not be rewritten.

`Khmer.ttf` is **not** in the WOPI `platformFonts` allowlist. It is family
"Khmer", but the file has 125 glyphs, no GSUB and no Khmer codepoints (legacy
Latin encoding), so allow-listing it made documents using it render with a
font that cannot draw Khmer.

### Theme-driven runs

Word stores header/footer and default text as `<w:rFonts w:asciiTheme="…"
w:cstheme="minorBidi"/>` with no family name, and Office ships
`<a:cs typeface=""/>` in the theme. Those runs have nothing for the WOPI
sanitizer to rewrite, so they used to fall through to the engine's CTL default
font list. `sanitize.go` now fills the empty `<a:cs>` slot with Khmer Digital
and, when a package has no theme part at all, pins every theme reference on the
run itself. Installed families are never touched.

`dric/coolwsd/coolkitconfig.xcu` sets `CTL_TEXT`/`CTL_HEADING`/
`CTL_PRESENTATION`/`CTL_SPREADSHEET`/`CTL_DISPLAY` to Khmer Digital first.
Khmer is complex-script text, so those lists — not `LATIN_*` — resolve
header/footer and other font-less private runs.

## Khmer pack (37 families)

These are the legacy/display Khmer families previously uploaded to the WOPI
`/home/appuser/fonts` volume. Keeping them here makes the image reproducible.
`dric/verify.sh` fails the build if any file is missing.

- **Mondulkiri:** Khmer Mondulkiri-s, Khmer Mondulkiri-s Semibold, Khmer
  Mondulkiri-s xdict, Khmer Mondulkiri-s xhigh
- **Muol:** Khmer Muol, Kh Muol, Kh Muol Pali
- **Battambang / Siemreap / Koulen:** Kh Battambang, Kh Siemreap, Kh Koulen,
  Kh Koulen L
- **Fasthand:** Kh Fasthand, Kh MPS Fasthand
- **Regional / display:** Khmer Arun, Khmer DottedExtend, Khmer Eng,
  Khmer Kampongtrach, Khmer Kampot, Khmer Kep, Khmer Khao I Dang, Khmer Kolab,
  Khmer Angkulileka, Khmer Arrow, Khmer Chantha, Khmer Chrieng1, Khmer
- **Legacy / other:** Khmer OS Freehand, Kh-TSKanTout (file also declares
  Khmer CLP E1), NiDA Chenla (file also declares Khmer CLP A1), Khmer Arun
  (file also declares Khmer Element), Khmer M1, Khmer M2, Khmer MEF1,
  Khmer MEF2, Kh Metal Chrieng, Kh Bokor, Kh Dangrek, Kantumruy Pro

## Pruned base fonts

Collabora's base image ships extra Latin/English families that the office does
not use. `dric/build.sh` removes the files listed in
`dric/fonts-prune-latin.txt` from the staged font directory:

- decorative/template faces: Agdasima, Bacasime Antique, Belanosima, Caprasimo,
  Karla, Lugrasimo, Lumanosimo, Lunasima, Miriam Libre, Rubik;
- Gentium Basic / Gentium Book Basic;
- Linux Libertine / Linux Biolinum.

No Khmer font is listed in the prune file. The list is applied after this
directory is copied into the staging tree, so every build produces the same
font set. `dric/verify.sh` fails if a pruned file is still present.

## Adding a font

1. Put the file in this directory.
2. Keep the filename stable; the WOPI `platformFonts` allowlist and documents
   refer to the family name stored in the font metadata, not the filename.
3. Add the family name (lowercase) to
   `unity-office-server-prod/pkg/wopi/platform_fonts.go` so the sanitizer does
   not rewrite it to Khmer Digital.
4. Check the font's license metadata before committing. The pack is
   redistributed inside the engine image.
5. Run `dric/verify.sh` after a build; it checks the expected files.
