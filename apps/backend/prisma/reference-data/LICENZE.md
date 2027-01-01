# Licenze dei dati di riferimento

| File                    | Fonte                                                                                      | Data di estrazione | Licenza                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------ | ------------------ | ------------------------------------------------------------------------------------- |
| `coordinate-comuni.csv` | Wikidata, proprietà P635 (codice ISTAT) e P625 (coordinate), da https://query.wikidata.org | 2026-12-28         | CC0 1.0 (pubblico dominio), https://creativecommons.org/publicdomain/zero/1.0/deed.it |

Il file si rigenera con `node prisma/build-coordinate-comuni.js`.

Aggiunte a mano il 2027-01-01 (stessa fonte): i codici 041032, 041033, 041060, 099030 e 099031. Lo
script non trova i primi tre con la ricerca dei codici storici: dopo una rigenerazione vanno
controllati (`coordinate-comuni.csv.spec.ts` vuole le coordinate di ogni comune).

`comuni.csv`: 099030 Montecopiolo e 099031 Sassofeltrio (provincia di Rimini dal 17/06/2021) da
ISTAT, https://www.istat.it/storage/codici-unita-amministrative/Elenco-comuni-italiani.csv,
consultato il 2027-01-01.

CAP dei due codici (47868 e 47869, dal 06/12/2021), consultati il 2027-01-01: sito del comune
(https://comune.montecopiolo.rn.it/ e https://comune.sassofeltrio.rn.it/, pagine delle notizie) e
https://www.nonsolocap.it/emilia-romagna/79-cap-provincia-di-rimini/.
