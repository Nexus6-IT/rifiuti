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

## Aggiornamento del 2027-01-02

`comuni.csv`: la colonna `sostituitoDa` collega un codice superato a quello del comune che oggi ne
comprende il territorio; le righe superate restano. Codici, nomi, province e codici catastali dei 7
comuni aggiunti dall'elenco ISTAT qui sopra, riletto il 2027-01-02. Misiliscemi (081025) nasce da
una parte di Trapani: nessun codice punta a lui.

Fonte delle fusioni e delle incorporazioni: https://it.wikipedia.org/wiki/Fusione_di_comuni_italiani
(CC BY-SA 4.0) e le voci dei singoli comuni; per Montecopiolo e Sassofeltrio l'elenco ISTAT.

Coordinate dei 7 codici: Wikidata (CC0), stessa interrogazione dello script.

CAP dei 7 codici, consultati il 2027-01-02:

| Comune                          | CAP   | Fonte                                                                    |
| ------------------------------- | ----- | ------------------------------------------------------------------------ |
| Moransengo-Tonengo              | 14027 | https://www.comune.moransengotonengo.at.it                               |
| Bardello con Malgesso e Bregano | 21009 | https://www.comune.bardelloconmalgessoebregano.va.it                     |
| Uggiate con Ronago              | 22029 | https://www.comune.uggiateconronago.co.it                                |
| Sovizzo                         | 36049 | https://www.comune.sovizzo.vi.it/novita/nuovo-codice-avviamento-postale/ |
| Setteville                      | 32038 | https://www.comune.setteville.bl.it                                      |
| Santa Caterina d'Este           | 35049 | https://www.comune.santacaterinadeste.pd.it                              |
| Misiliscemi                     | 91031 | https://www.comune.misiliscemi.tp.it                                     |

### Fusioni del 2026

Fonte ISTAT: https://www.istat.it/storage/codici-unita-amministrative/Elenco-comuni-italiani.xlsx,
foglio «CODICI al 21_02_2026», consultato il 2027-01-02 (il file `.csv` della stessa pagina, usato
sopra, è fermo al 26/01/2024). Lirio 018082 è incorporato in Montalto Pavese 018094; Castegnero 024027
e Nanto 024071 formano Castegnero Nanto 024129 (catastale M439). Coordinate di 024129 da Wikidata
(CC0). CAP vuoto: il comune ne ha due (36020 e 36024, https://www.tuttitalia.it/veneto/82-castegnero-nanto/).

**Non ancora recepiti: i codici della Sardegna cambiati dal 2026.** `comuni.csv` e `province.csv`
tengono per la Sardegna i codici precedenti.
