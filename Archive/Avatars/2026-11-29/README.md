# Legacy avatar archive

The manifest indexes every file in the pre-redesign avatar library, including original sprite sheets, previews, portraits and attribution. The Git revision is the source of record. The manifest includes the Git blob and SHA-256 for each file.

[Browse the immutable avatar source tree](https://github.com/Daijunfan/Aexus-Bot/tree/fdafd304a7148a681fad3c97f861c578bd4945b8/src/renderer/src/assets/pets).

To recover the contents into a new directory from an existing clone:

```sh
mkdir -p legacy-avatar-source
git archive fdafd304a7148a681fad3c97f861c578bd4945b8 src/renderer/src/assets/pets | tar -xf - -C legacy-avatar-source
```

The local archive additionally preserves the matching asset generators and redistribution review. This index references the existing Git objects. It contains no production assignments, user data, credentials or duplicate artwork files. The asset notices and review statuses continue to apply.
