# Shared AIC works

This folder holds AIC works that are shared through this repository. Each `.sqlite` file is made with `aic export`, so it is one complete file that git can store.

| File | Work |
| --- | --- |
| `aic-design.sqlite` | AIC 설계 (AIC design): flowcharts and mind maps about how AIC is built |
| `aic-design.html` | The same design on one page: text, two mind maps and six flowcharts that zoom and fold, and all decisions as a folding list. It is the html output of an HTML Design screen of that work |

## Read the design on one page

Open https://aic.aiakiv.net/design in a browser. It is the same file as `aic-design.html`.

GitHub shows an html file as source text. To read the file from this repository, download it and open it in a browser. It opens on its own: it loads nothing from outside, and only the two fixed viewer scripts of AIC run in it.

## Open a work

```
aic import design/aic-design.sqlite
```

AIC shows what it will add and asks first. If you already have a work with the same id, the imported one gets a new id.

## Update a file

Export the work again over a new file name, then replace the old file:

```
aic export <work id> --out design/aic-design.new.sqlite
```

Do not commit the live storage file (`aic.sqlite` and its `-wal` and `-shm` files). Most recent changes sit in the `-wal` file, and git cannot merge two copies of a database.

An export leaves out connection IDs, credentials of external connections, originals of large files and files in work folders.
