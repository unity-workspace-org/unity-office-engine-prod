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

`99-unity-office-khmer.conf` aliases `Khmer OS Muol`/`Khmer OS Battambang` and
routes Arial, Calibri, Cambria, Times New Roman, Open Sans, Trebuchet MS,
Caveat, Economica, Caprasimo, `sans-serif`, `serif` and `monospace` to Khmer
Digital. `fc_local.conf` adds the stock metric aliases (Calibri→Carlito,
Cambria→Caladea, Arial→Liberation Sans, …).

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
