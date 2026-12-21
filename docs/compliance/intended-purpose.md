# DocDoppler — Destination d'usage du logiciel

> **PROJET — à relire.** Document de travail rédigé le 7 décembre 2026, non
> validé. Il doit être relu, corrigé si nécessaire, puis signé par le médecin.
> Il ne constitue pas un avis juridique ou réglementaire.

## 1. À quoi sert le logiciel

DocDoppler est un outil d'aide à la saisie, à la documentation et à la mise en
forme du compte rendu d'écho-Doppler vasculaire artériel (troncs
supra-aortiques, aorte abdominale, artères des membres inférieurs).

Il est utilisé au sein d'un seul cabinet, sur le réseau local du cabinet, par le
médecin et son secrétariat. Il permet :

- d'enregistrer l'identité du patient et ses antécédents (facteurs de risque) à l'accueil ;
- de transmettre l'identité du patient et la liste de ses antécédents à l'échographe (liste de travail), afin d'éviter une nouvelle saisie sur l'appareil ;
- au médecin, de saisir les mesures et les constatations de son examen, puis sa conclusion ;
- de mettre en forme ces éléments dans un compte rendu au format PDF, à l'en-tête du cabinet.

## 2. À quoi le logiciel ne sert pas

- Il n'est pas un outil d'aide au diagnostic.
- Il ne réalise aucune interprétation autonome des données de l'examen.
- Il ne propose ni diagnostic, ni conduite à tenir, ni traitement.
- Il ne remplace ni l'examen, ni le jugement du médecin, ni sa conclusion, que le médecin rédige lui-même.
- Il n'échange aucune donnée avec l'extérieur du cabinet (pas de messagerie de santé, pas de prise de rendez-vous en ligne, pas d'accès patient).

Toute valeur calculée ou déduite par le logiciel est une proposition : le
médecin la vérifie, peut la modifier et la valide avant l'émission du compte
rendu. Le compte rendu émis engage le médecin, non le logiciel.

## 3. Valeurs calculées ou déduites par le logiciel

Liste établie à partir du logiciel dans son état actuel
(détail dans `feature-classification.md`) :

1. **IPS (indice de pression systolique), droit et gauche** — pression systolique de cheville divisée par la plus élevée des deux pressions brachiales, arrondi à deux décimales.
2. **Qualification du diamètre de l'aorte abdominale** — « Normal » en dessous de 25 mm, « Ectasie » de 25 à moins de 30 mm, « Anévrisme » à partir de 30 mm, inscrite à la suite du diamètre saisi.
3. **Flux déduit du spectre**, pour chaque artère des membres inférieurs — « laminaire » pour un spectre triphasique, « amortie » pour un spectre monophasique, aucune mention pour un spectre diphasique.
4. **Repères** — rappel fixe de valeurs seuils imprimé sous chaque région examinée (vitesses à l'ACI, diamètre aortique, spectres, IPS). Ce texte ne dépend pas des valeurs saisies.
5. **Ligne « Bilan vasculaire »** — liste des antécédents cochés à l'accueil, reprise sur le compte rendu et transmise à l'échographe.
6. **Âge du patient**, calculé à partir de la date de naissance et affiché à l'écran uniquement.
7. **Mentions de mise en forme** — unité « mm » ajoutée au diamètre aortique, paragraphe « Technique » construit à partir des paramètres du cabinet, numéro d'examen attribué automatiquement.

Les autres valeurs (IMT, rapport ACI/ACC, vitesses, spectres, pressions,
constatations, conclusion) sont saisies par le médecin et reproduites telles
quelles.

**Ce que le médecin voit et peut modifier (état au 21 décembre 2026).**

- L'IPS, la qualification du diamètre aortique et la mention du flux
  (points 1 à 3) sont affichés dans le formulaire dès la saisie, avec la
  mention « calculé ». Pour chaque compte rendu, le médecin peut remplacer
  chacune de ces valeurs par la sienne, ou la retirer. Une valeur ainsi saisie
  n'est plus recalculée par le logiciel ; si le calcul donne un autre résultat,
  le formulaire le signale et propose de le reprendre. Le compte rendu imprime
  la valeur retenue, sans la mention « calculé ».
- Le cabinet peut désactiver, dans les paramètres, la proposition de
  qualification aortique, la proposition de flux et l'impression des
  « Repères ».
- Un compte rendu reste un **brouillon** tant que le médecin ne l'a pas
  **validé**. Un brouillon ne produit qu'un aperçu portant la mention
  « BROUILLON — non validé » sur chaque page, accessible au seul médecin. La
  validation est réservée au médecin ; elle récapitule les valeurs calculées et
  saisies, enregistre son nom, la date et l'heure, et établit le PDF, qui est
  alors conservé tel quel : les modifications ultérieures de la fiche du
  patient ou des paramètres ne le changent pas.

**Limites à connaître avant signature.**

- Les « Repères » (point 4) ne peuvent être qu'imprimés ou non, pour tous les
  comptes rendus du cabinet : leur texte n'est pas modifiable et le choix ne se
  fait pas compte rendu par compte rendu.
- La ligne « Bilan vasculaire » (point 5) suit les antécédents cochés sur la
  fiche du patient ; sa formulation et son ordre sont fixes. Les mentions de
  mise en forme (point 7) ne sont pas modifiables compte rendu par compte
  rendu. Le médecin les voit dans l'aperçu avant de valider.
- Un compte rendu validé ne peut plus être modifié ni supprimé. Il n'existe pas
  encore de procédure de rectification dans le logiciel : une correction passe
  par un nouveau compte rendu, l'ancien restant consultable.
- Les comptes rendus enregistrés avant la mise en place de la validation sont
  tous à l'état de brouillon : aucun n'est réputé validé par le logiciel.

## 4. Évolution prévue, non réalisée

La reprise des mesures transmises par l'échographe (compte rendu structuré
DICOM) est à l'étude. Les valeurs reprises, ainsi que le rapport ACI/ACC qui en
serait calculé, seront présentées comme des propositions que le médecin accepte
ou corrige ; aucune ne sera reportée sur le compte rendu sans son accord. Le
présent document sera mis à jour avant toute mise en service de cette fonction.

## 5. Relecture et accord du médecin

Je soussigné(e) déclare avoir relu la présente description, et confirme qu'elle
correspond à l'usage que je fais du logiciel. Je vérifie et valide chaque compte
rendu avant son émission.

Observations ou corrections :

......................................................................................

......................................................................................

| | |
|---|---|
| Médecin (nom, prénom) | .................................................. |
| Date | ....... / ....... / ............ |
| Signature | &nbsp;<br><br><br> |

Rédaction du projet : Telek-Software, pour relecture — version du 7 décembre 2026.
