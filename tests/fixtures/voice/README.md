# Voice fixtures

Clips made on this Mac with `say -o x.aiff "text"` and `afconvert -f WAVE -d LEI16@16000 -c 1 x.aiff x.wav`.
The `.txt` next to each clip is the expected transcript (what was spoken). Text to speech, not a human, so a
recogniser should be close to perfect; the test allows a word error rate of 0.34 or less.
`cc-listen --file` tests need Speech Recognition permission and are skipped until it is granted.
Regenerate with the two commands above (no installs needed).
