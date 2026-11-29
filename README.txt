SONORA 2 — instrument bez fałszywych nut
=========================================

Jak grać
--------
- Wybierz Nastrój (pasek u góry). Każdy ustawia dwa instrumenty, skalę, tonację,
  tło i efekty.
- Lewa połowa płyty = niższy instrument, prawa = wyższy. Obie grają w tej samej
  skali, więc każda kombinacja dźwięków do siebie pasuje.
- Wysokość palca na płycie = dynamika i jasność (nisko cicho i ciemno, wysoko
  głośno i jasno). Smyczki płynnie przechodzą między nagraniem cichym a głośnym.
- Instrumenty szarpane (harfa, fortepian, pizzicato, marimba, dzwonki, handpan):
  przeciągnij palcem w bok, a zagrają glissando. Dźwięki wybrzmiewają po
  oderwaniu palca.
- Instrumenty smyczkowe i dęte: przytrzymaj palec, a dźwięk trwa. Przesuń palec,
  a melodia płynie legato. Kołysanie palcem lub mocniejszy nacisk dodaje wibrato.
- Tło: Burdon (stały akord) albo Akordy (powolna progresja co 9 s). Dźwięki
  bieżącego akordu świecą na płycie (kropki pod nutami), ale grać można wszystko.
- Hold: dotknij, a dźwięk zostaje. Dotknij go ponownie, by zgasić.
- Klawiatura komputera: a s d f g h j k l ; ' gra prawą strefę.

Dlaczego nic nie zgrzyta
------------------------
Każdy akord tła sprawdza skrypt scripts/validate-harmony.ts (npm run
check:harmony): żaden dźwięk skali nie leży o półton nad dźwiękiem akordu, do
którego nie należy (tzw. dźwięk unikany, np. F nad akordem C-dur). Wyjątkiem jest
skala chromatyczna, która z definicji zawiera wszystko.

Uruchomienie
------------
  npm install
  npm run dev      (http://localhost:3000)
  npm run build    (gotowa wersja w dist/, działa z dowolnego folderu)

Jako PWA (offline): wrzuć dist/ na hosting HTTPS i na telefonie wybierz
„Dodaj do ekranu początkowego”. Nagrania są cache'owane przy pierwszym użyciu.

Nagrania
--------
public/samples/ (ok. 8,5 MB, mono MP3 96 kb/s) pochodzą z VSCO‑2 Community
Edition, Versilian Studios, licencja CC0. Pianino: Simon Dalzell / Ivy Audio,
redystrybucja dozwolona przez Versilian Studios.

scripts/process_samples.py odtwarza je ze źródeł
(VSCO_DIR=ścieżka/do/VSCO-2-CE python3 scripts/process_samples.py public/samples src/audio/sampleManifest.ts):
  - wysokość mierzona algorytmem pYIN, a strojenie poprawiane do zmierzonej
    wysokości, nie do nazwy pliku,
  - wyrównana głośność nut,
  - bezszwowe pętle (crossfade o stałej mocy) dla dźwięków trzymanych,
  - manifest src/audio/sampleManifest.ts.
scripts/verify_loops.py sprawdza złącza pętli po dekodowaniu MP3.

Struktura
---------
src/audio/synthEngine.ts  silnik: głosy, efekty, szyna tła, limiter
src/audio/sampler.ts      ładowanie nagrań, legato, warstwy dynamiki
src/audio/harmony.ts      progresje akordów i odtwarzacz tła
src/audio/instruments.ts  instrumenty i Nastroje
src/audio/scales.ts       skale, układ płyty, kolory nut (koło kwintowe)
src/components/PlayStage  płyta do gry (gesty, glissando, wizualizacja)

Aplikacja na Androida (APK)
---------------------------
Folder android/ to gotowy projekt Androida (Capacitor 8), a ikona jest w assets/.

Najprościej: GitHub zbuduje APK sam (.github/workflows/android-apk.yml).
  1. Wrzuć ten projekt do repozytorium na GitHubie.
  2. Po każdym wypchnięciu zmian GitHub Actions buduje APK (5–8 min).
  3. Zakładka Releases -> sonora.apk -> pobierz na telefonie i zainstaluj
     (Android zapyta o zgodę na instalację z tego źródła).
  Każda kompilacja jest podpisana nowym kluczem debug, więc przed
  instalacją nowszej wersji odinstaluj poprzednią.

Lokalnie (Android Studio + Node.js):
  npm install
  npm run build
  npx cap sync android
  następnie otwórz folder android/ w Android Studio
  i wybierz Build -> Build APK(s).
