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

**Point à régler avant signature.** Dans la version actuelle du logiciel, l'IPS,
la qualification du diamètre aortique, la mention du flux et les « Repères » ne
peuvent pas être modifiés ni retirés par le médecin ; la qualification
aortique et le flux n'apparaissent que sur le PDF, et un compte rendu
enregistré ne peut pas être corrigé (il faut en créer un nouveau). Le principe
énoncé à la section 2 ne sera donc pleinement vrai qu'une fois les évolutions
prévues réalisées (valeurs marquées « calculé » et modifiables, étape de
validation par le médecin). D'ici là, le médecin vérifie ces valeurs sur le PDF
avant de le remettre.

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
