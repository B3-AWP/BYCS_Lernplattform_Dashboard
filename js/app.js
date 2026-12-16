// ============================================================
// app.js — Ablaufsteuerung und Kachelansicht
//
// Pflichtaufgaben als kleine Kacheln, nach Thema gruppiert, mit
// Status-Badge und Filter. Ziel ist der schnelle Sprung in die
// nächste Aufgabe.
//
// Datenweg: Plan, Schiene, Moodle-Status, Bilanz. Hilfsanzeigen
// (Laden, Fehler, Klassenauswahl, Testleiste) kommen aus view.js.
// ============================================================

import { ladePlan, waehleKurse, PlanFehler } from './plan.js';
import { ladeAllenStatus } from './moodle.js';
import { ermittleSchiene, merkeSchiene } from './schiene.js';
import { verbinde, ZUSTAND, ZUSTAND_TEXT, ZUSTAND_HINWEIS } from './status.js';
import { berechneBilanz, formatStunden, ermittleNote } from './bilanz.js';
import {
    zeigeLaden, zeigeFehler, zeigeWarnung, zeigeKlassenAuswahl,
    zeichneTestleiste, zeigeZeitraum
} from './view.js';
import {
    istTestmodus, testDatum, testSchiene, testDaten, testAlleKurse,
    baueBeispielStatus, setzeParameter, verlasseTestmodus
} from './testmodus.js';

const BASIS = 'https://lernplattform.bycs.de';

const wurzel = document.getElementById('dashboard');
const testleiste = document.getElementById('testleiste');
const aktualisierenKnopf = document.getElementById('aktualisieren');
const zeitraum = document.getElementById('zeitraum');

// ------------------------------------------------------------
// Status-Gruppen für Badge und Filter
//
// Die Zustände aus status.js, ergänzt um "gesperrt": Aufgaben eines
// noch nicht freigeschalteten Kurses sollen nicht als "offen"
// erscheinen — man kann sie nicht tun.
// "Status unbekannt" zählt beim Filtern als offen, behält aber
// seinen eigenen Badge-Text.
//
// Bewertete Aufgaben mit schwacher Note (ab SCHWACH_AB_NOTE) bleiben
// "bewertet" und bekommen nur Rost statt Grün — die Kachel soll nicht
// "alles gut" signalisieren. Bewusst ohne Handlungsaufforderung wie
// "Überarbeiten": Tests lassen sich nur einmal ausführen, und ob eine
// Aufgabe erneut eingereicht werden kann, verrät die Übersicht nicht.
// ------------------------------------------------------------

const SCHWACH_AB_NOTE = 5;

// Gesamtfortschritt: statt eines Notenschnitts eine von vier Stufen.
// Worte statt Ziffern — eine Stufe beschreibt, wie gut etwas ist,
// ein Schnitt lädt zum Vergleichen ein. Bewusst ohne Sterne, die wie
// ein Ranking wirken. Die Stufe folgt aus der Note, die der
// Notenschlüssel dem Durchschnitt zuordnet.
const STUFEN = [
    { id: 'exzellent',     text: 'Exzellent',         abNote: 1 },
    { id: 'solide',        text: 'Solide',            abNote: 2 },
    { id: 'ausbaufaehig',  text: 'Ausbaufähig',       abNote: 4 },
    { id: 'unzureichend',  text: 'Nicht ausreichend', abNote: 5 }
];

// nurWennVorhanden: Filter, die meist leer sind, erscheinen nur bei
// Bedarf; die übrigen bleiben stehen und werden bei 0 nur blass.
const FILTER = [
    { id: 'offen',    text: 'Offen',     passt: a => a.gruppe === 'offen' },
    { id: 'entwurf',   text: 'Entwurf',   passt: a => a.gruppe === 'entwurf' },
    { id: 'abgegeben', text: 'Abgegeben', passt: a => a.gruppe === 'abgegeben' },
    { id: 'bewertet',  text: 'Bewertet',  passt: a => a.gruppe === 'bewertet' },
    { id: 'gesperrt',  text: 'Gesperrt',  passt: a => a.gruppe === 'gesperrt', nurWennVorhanden: true }
];

function gruppeVon(aufgabe) {
    if (aufgabe.kursGesperrt) return 'gesperrt';
    switch (aufgabe.zustand) {
        case ZUSTAND.ENTWURF:   return 'entwurf';
        case ZUSTAND.ABGEGEBEN: return 'abgegeben';
        case ZUSTAND.BEWERTET:  return 'bewertet';
        default:                return 'offen';
    }
}

function istSchwach(aufgabe, notenschluessel) {
    if (aufgabe.gruppe !== 'bewertet') return false;
    const stufe = ermittleNote(notenschluessel, aufgabe.bewertung);
    return Boolean(stufe) && Number(stufe.note) >= SCHWACH_AB_NOTE;
}

/**
 * Stufe zu einem Prozentwert, oder null ohne Notenschlüssel.
 */
function stufeFuer(prozent, notenschluessel) {
    const note = Number(ermittleNote(notenschluessel, prozent)?.note);
    if (!Number.isFinite(note)) return null;
    return STUFEN.findLast(stufe => note >= stufe.abNote) ?? null;
}

function istAbgegeben(aufgabe) {
    return aufgabe.gruppe === 'abgegeben' || aufgabe.gruppe === 'bewertet';
}

// ------------------------------------------------------------
// Filterzustand — liegt im Adress-Anker, damit ein Neuladen oder
// "Aktualisieren" die Auswahl nicht verliert und sich eine Sicht
// wie #status=offen als Lesezeichen ablegen lässt.
// ------------------------------------------------------------

function leseFilter() {
    const werte = new URLSearchParams(location.hash.slice(1));
    return {
        status: werte.get('status') || 'alle',
        thema: werte.get('thema') || null
    };
}

function schreibeFilter(filter) {
    const werte = new URLSearchParams();
    if (filter.status !== 'alle') werte.set('status', filter.status);
    if (filter.thema) werte.set('thema', filter.thema);
    const anker = werte.toString();
    history.replaceState(null, '', anker ? `#${anker}` : location.pathname + location.search);
}

// ------------------------------------------------------------
// Ablauf — entspricht app.js
// ------------------------------------------------------------

let plan = null;
let schiene = null;
let klasse = null;
let laueft = false;
let modell = null;
// Bereits gestarteter Statusabruf, falls die Klassenauswahl
// dazwischenkam — wird nach der Wahl genau einmal übernommen.
let statusVorab = null;

async function starte() {
    if (laueft) return;
    laueft = true;
    setzeKnopfZustand(true);

    try {
        if (!plan) {
            zeigeLaden(wurzel, 'Lade Planung …');
            plan = await ladePlan();
        }

        // Klassenerkennung und Statusabruf laufen überlappend.
        // Reihenfolge ist wichtig: Moodle arbeitet Anfragen derselben
        // Sitzung nacheinander ab. Die Profilanfrage geht deshalb
        // zuerst raus — bestimmeSchiene() ruft fetch noch vor seinem
        // ersten await —, damit sie nicht hinter den Übersichtsseiten
        // ansteht und in ihr Zeitlimit läuft.
        const schieneVorgang = schiene ? null : bestimmeSchiene();

        // Wirft die Kursauswahl, geschieht das unten an derselben
        // Stelle wie bisher — erst nach einer etwaigen Klassenauswahl.
        let vorab = statusVorab;
        statusVorab = null;
        if (!vorab) {
            try {
                const sicht = baueSicht();
                vorab = { sicht, status: holeStatus(sicht) };
            } catch {
                vorab = null;
            }
        }

        if (schieneVorgang) {
            schiene = await schieneVorgang;
            if (!schiene) {
                statusVorab = vorab;
                zeigeKlassenAuswahl(wurzel, plan.klassenZuSchiene, plan.schienen, waehleKlasse);
                return;
            }
        }

        const sicht = vorab?.sicht ?? baueSicht();
        zeigeLaden(wurzel, 'Lade Stand aus der Lernplattform …');
        const { status, fehler } = await (vorab?.status ?? holeStatus(sicht));
        const aufgaben = verbinde(sicht, status);
        const bilanz = berechneBilanz(
            sicht, aufgaben, schiene, stichtag(), klasse ? [klasse] : []
        );

        modell = baueModell(bilanz);
        zeichne();
        zeigeZeitraum(zeitraum, bilanz);
        zeichneTestleisteFallsNoetig();

        if (fehler.length > 0) zeigeWarnung(wurzel, fehler);

    } catch (fehler) {
        if (fehler instanceof PlanFehler) {
            zeigeFehler(wurzel, 'Die Planungsdatei kann nicht verwendet werden', fehler.meldungen);
        } else {
            console.error(fehler);
            zeigeFehler(wurzel, 'Das Dashboard konnte nicht geladen werden', [
                fehler.message,
                'Prüfe, ob du in der Lernplattform angemeldet bist, und lade die Seite neu.'
            ]);
        }
        zeichneTestleisteFallsNoetig();
    } finally {
        laueft = false;
        setzeKnopfZustand(false);
    }
}

async function bestimmeSchiene() {
    if (istTestmodus()) {
        const gewaehlt = testSchiene();
        if (gewaehlt && gewaehlt in plan.schienen) return gewaehlt;
        return Object.keys(plan.schienen)[0] ?? null;
    }

    zeigeLaden(wurzel, 'Ermittle deine Klasse …');
    const ergebnis = await ermittleSchiene(plan);
    if (ergebnis.schiene && ergebnis.klassen.length === 1) {
        klasse = ergebnis.klassen[0];
        merkeSchiene(ergebnis.schiene, klasse);
    }
    return ergebnis.schiene;
}

function baueSicht() {
    return { ...waehleKurse(plan, zeigeAlleKurse()), alleKurse: plan.kurse };
}

async function holeStatus(sicht) {
    const muster = istTestmodus() ? testDaten() : null;
    if (muster) return { status: baueBeispielStatus(sicht, muster), fehler: [] };
    return ladeAllenStatus(sicht.kurse);
}

function zeigeAlleKurse() {
    return istTestmodus() && testAlleKurse();
}

function stichtag() {
    return istTestmodus() ? testDatum() : new Date();
}

function zeichneTestleisteFallsNoetig() {
    if (!istTestmodus() || !testleiste) return;
    zeichneTestleiste(
        testleiste,
        {
            datum: testDatum(),
            schiene,
            daten: testDaten(),
            kurse: testAlleKurse() ? 'alle' : '',
            schienen: plan?.schienen ?? {}
        },
        { beiAenderung: setzeParameter, beiVerlassen: verlasseTestmodus }
    );
}

function waehleKlasse(gewaehlt) {
    klasse = gewaehlt;
    schiene = plan.klassenZuSchiene[gewaehlt];
    merkeSchiene(schiene, klasse);
    starte();
}

function setzeKnopfZustand(aktiv) {
    if (!aktualisierenKnopf) return;
    aktualisierenKnopf.disabled = aktiv;
    aktualisierenKnopf.textContent = aktiv ? 'Wird geladen …' : 'Aktualisieren';
}

// ------------------------------------------------------------
// Modell für die Kachelansicht
// ------------------------------------------------------------

/**
 * Bereitet die Bilanz für die Kacheln auf: Aufgaben mit Gruppe und
 * Kurs, Themen in Reihenfolge ihres ersten Auftretens im Plan.
 */
function baueModell(bilanz) {
    const mehrereKurse = bilanz.kurse.length > 1;

    const aufgaben = bilanz.kurse.flatMap(kurs =>
        kurs.aufgaben.map(roh => {
            const aufgabe = {
                ...roh,
                kursTitel: kurs.titel,
                moodleCourseId: kurs.moodleCourseId,
                freischaltung: kurs.freischaltung,
                thema: roh.abschnitt || 'Sonstiges',
                gruppe: gruppeVon(roh)
            };
            aufgabe.schwach = istSchwach(aufgabe, bilanz.notenschluessel);
            return aufgabe;
        })
    );

    const themen = [];
    aufgaben.forEach(aufgabe => {
        let thema = themen.find(t => t.name === aufgabe.thema);
        if (!thema) {
            thema = { name: aufgabe.thema, aufgaben: [], link: null };
            themen.push(thema);
        }
        thema.aufgaben.push(aufgabe);

        // Erster Kurs, der für das Thema einen Abschnitt kennt, liefert den Link.
        if (!thema.link) {
            const nummer = plan.kurse.find(k => k.id === aufgabe.kursId)
                ?.themenAbschnitte?.[aufgabe.thema];
            if (nummer !== undefined && !aufgabe.kursGesperrt) {
                thema.link = `${BASIS}/course/view.php?id=${aufgabe.moodleCourseId}#section-${nummer}`;
            }
        }
    });
    themen.forEach(thema => {
        thema.abgegeben = thema.aufgaben.filter(istAbgegeben).length;
    });

    return { bilanz, aufgaben, themen, mehrereKurse };
}

// ------------------------------------------------------------
// Darstellung
// ------------------------------------------------------------

function zeichne() {
    // Das Element unter einem offenen Hilfetext verschwindet gleich
    versteckeHilfe();
    const filter = leseFilter();

    // Ein Thema oder Filter aus einem alten Lesezeichen, das es nicht
    // mehr gibt, würde alles ausblenden — dann lieber ohne.
    if (filter.thema && !modell.themen.some(t => t.name === filter.thema)) {
        filter.thema = null;
    }
    if (filter.status !== 'alle' && !FILTER.some(f => f.id === filter.status)) {
        filter.status = 'alle';
    }

    wurzel.replaceChildren(
        standLeiste(modell),
        filterLeiste(modell, filter),
        kachelBereich(modell, filter)
    );
}

function setzeFilter(aenderung) {
    const filter = { ...leseFilter(), ...aenderung };
    schreibeFilter(filter);
    zeichne();
}

/**
 * Eine Zeile Stand. Balken und Soll-Strich messen beide in Stunden,
 * damit ihr Abstand die Lage zum Plan zeigt.
 *
 * Bewusst ohne Zahl für Rückstand oder Vorsprung: Eine wachsende
 * Defizitzahl entmutigt gerade die, die aufholen sollen, und sagt
 * nicht, was als Nächstes zu tun ist. Der Strich zeigt die Lage
 * ohne Wertung.
 */
function standLeiste({ bilanz, aufgaben }) {
    const leiste = el('section', 'stand');
    leiste.setAttribute('aria-label', 'Dein Stand');

    const sichtbar = aufgaben.filter(a => a.gruppe !== 'gesperrt');
    const abgegeben = sichtbar.filter(istAbgegeben).length;

    const zahl = el('p', 'stand-zahl');
    zahl.append(
        el('strong', '', `${abgegeben} von ${sichtbar.length}`),
        document.createTextNode(' Pflichtaufgaben abgegeben')
    );

    const stundenText =
        `${formatStunden(bilanz.stundenAbgegeben)} von ${formatStunden(bilanz.stundenGesamt)} Stunden abgegeben, ` +
        `der Strich zeigt, wo der Plan heute steht`;

    const balken = el('div', 'stand-balken');
    balken.setAttribute('role', 'progressbar');
    balken.setAttribute('aria-valuemin', '0');
    balken.setAttribute('aria-valuemax', '100');
    balken.setAttribute('aria-valuenow', String(Math.round(bilanz.ist * 100)));
    balken.setAttribute('aria-valuetext', stundenText);
    hilfe(balken, stundenText);
    const fuellung = el('span', 'stand-fuellung');
    fuellung.style.width = `${Math.min(bilanz.ist, 1) * 100}%`;
    // Strich: hier sollte man laut Stundenplan heute stehen
    const soll = el('span', 'stand-soll');
    soll.style.left = `${Math.min(bilanz.soll, 1) * 100}%`;
    balken.append(fuellung, soll);

    const marken = el('div', 'stand-marken');
    // Statt eines Notenschnitts die Stufe des Durchschnitts
    const stufe = bilanz.qualitaet.anzahl > 0
        ? stufeFuer(bilanz.qualitaet.durchschnitt, bilanz.notenschluessel)
        : null;
    if (stufe) marken.append(stufenMarke(stufe, bilanz.qualitaet.anzahl));
    marken.append(el('span', 'stand-woche', wochenText(bilanz)));

    leiste.append(zahl, balken, marken);
    return leiste;
}

function stufenMarke(stufe, anzahl) {
    const marke = el('span', `marke marke-stufe-${stufe.id}`, `Bewertungen: ${stufe.text}`);
    hilfe(marke, anzahl === 1
        ? 'Bewertung deiner einen bewerteten Aufgabe — unabhängig davon, wie viel du schon abgegeben hast'
        : `Durchschnitt der Bewertungen deiner ${anzahl} bewerteten Aufgaben — unabhängig davon, wie viel du schon abgegeben hast`);
    return marke;
}

function wochenText(bilanz) {
    if (bilanz.woche === 0) return 'Unterricht noch nicht begonnen';
    if (bilanz.woche === bilanz.wochenGesamt && !bilanz.imBlock) {
        return `${bilanz.zeitraumTitel ?? 'Schuljahr'} abgeschlossen`;
    }
    return `${bilanz.imBlock ? '' : 'nach '}Blockwoche ${bilanz.woche}/${bilanz.wochenGesamt}`;
}

/**
 * Statusfilter. Die Themenknöpfe darunter erscheinen nur auf
 * schmalen Bildschirmen — auf breiten übernehmen die Spaltenköpfe
 * diese Aufgabe.
 */
function filterLeiste({ aufgaben, themen }, filter) {
    const leiste = el('section', 'filter');

    // Anzahlen beziehen sich auf das gewählte Thema, damit "Offen 2"
    // auch heißt: zwei Kacheln erscheinen, wenn man draufklickt.
    const basis = filter.thema ? aufgaben.filter(a => a.thema === filter.thema) : aufgaben;

    const status = el('div', 'filter-gruppe');
    status.setAttribute('role', 'group');
    status.setAttribute('aria-label', 'Nach Status filtern');
    status.append(filterKnopf('Alle', basis.length, 'alle', filter.status === 'alle',
        () => setzeFilter({ status: 'alle' })));
    FILTER.forEach(f => {
        const n = basis.filter(f.passt).length;
        const aktiv = filter.status === f.id;
        if (f.nurWennVorhanden && n === 0 && !aktiv) return;
        status.append(filterKnopf(f.text, n, f.id, aktiv,
            () => setzeFilter({ status: f.id })));
    });

    const themenGruppe = el('div', 'filter-gruppe nur-schmal');
    themenGruppe.setAttribute('role', 'group');
    themenGruppe.setAttribute('aria-label', 'Nach Thema filtern');
    themen.forEach(thema => {
        const aktiv = filter.thema === thema.name;
        const knopf = el('button', `filter-knopf thema-knopf${aktiv ? ' aktiv' : ''}`);
        knopf.type = 'button';
        knopf.setAttribute('aria-pressed', String(aktiv));
        knopf.append(
            el('span', 'thema-name', thema.name),
            el('span', 'filter-zahl', `${thema.abgegeben}/${thema.aufgaben.length}`)
        );
        knopf.addEventListener('click', () => setzeFilter({ thema: aktiv ? null : thema.name }));
        themenGruppe.append(knopf);
    });

    leiste.append(status, themenGruppe);
    return leiste;
}

/**
 * Ein Filterknopf. Bei 0 Treffern blass und nicht klickbar — außer
 * er ist gerade aktiv, sonst käme man nicht mehr heraus.
 */
function filterKnopf(text, anzahl, id, aktiv, beiKlick) {
    const knopf = el('button', `filter-knopf filter-${id}${aktiv ? ' aktiv' : ''}`);
    knopf.type = 'button';
    knopf.setAttribute('aria-pressed', String(aktiv));
    if (anzahl === 0 && !aktiv) knopf.disabled = true;
    if (id !== 'alle') {
        const punkt = el('span', `punkt punkt-${id}`);
        punkt.setAttribute('aria-hidden', 'true');
        knopf.append(punkt);
    }
    knopf.append(document.createTextNode(text), el('span', 'filter-zahl', String(anzahl)));
    knopf.addEventListener('click', beiKlick);
    return knopf;
}

/**
 * Themen als Spalten nebeneinander, Aufgaben darin untereinander —
 * so passen alle Pflichtaufgaben eines Halbjahrs auf einen Bildschirm.
 * Leere Spalten fallen weg, damit ein Filter keine Lücken hinterlässt.
 */
function kachelBereich({ themen, aufgaben, mehrereKurse }, filter) {
    const bereich = el('section', 'kachelbereich');
    const passt = FILTER.find(f => f.id === filter.status)?.passt ?? (() => true);
    let gezeigt = 0;

    themen
        .filter(thema => !filter.thema || thema.name === filter.thema)
        .forEach(thema => {
            const passende = thema.aufgaben.filter(passt);
            if (passende.length === 0) return;
            gezeigt += passende.length;

            const spalte = el('div', 'themenspalte');
            spalte.append(themenKopf(thema, filter), aufgabenListe(passende, mehrereKurse));
            bereich.append(spalte);
        });

    const ansage = el('p', 'nur-vorlesen');
    ansage.setAttribute('aria-live', 'polite');
    ansage.textContent = `${gezeigt} Aufgaben angezeigt`;
    bereich.prepend(ansage);

    if (gezeigt === 0) {
        const leer = el('div', 'leer');
        leer.append(el('p', '', leerText(filter.status)));
        const zurueck = el('button', 'knopf', 'Alle Aufgaben zeigen');
        zurueck.type = 'button';
        zurueck.addEventListener('click', () => setzeFilter({ status: 'alle', thema: null }));
        leer.append(zurueck);
        bereich.append(leer);
    }

    return bereich;
}

/**
 * Spaltenkopf: Klick auf den Namen blendet die übrigen Themen aus
 * (und wieder ein); der Pfeil daneben öffnet den Moodle-Abschnitt,
 * sofern plan.json ihn kennt.
 */
function themenKopf(thema, filter) {
    const kopf = el('h2', 'themen-kopf');
    const aktiv = filter.thema === thema.name;

    const knopf = el('button', `themen-knopf${aktiv ? ' aktiv' : ''}`);
    knopf.type = 'button';
    knopf.setAttribute('aria-pressed', String(aktiv));
    hilfe(knopf, aktiv ? 'Wieder alle Themen zeigen' : `Nur ${thema.name} zeigen`);
    knopf.append(
        el('span', 'themen-name', thema.name),
        el('span', 'themen-stand', `${thema.abgegeben}/${thema.aufgaben.length}`)
    );
    knopf.addEventListener('click', () => setzeFilter({ thema: aktiv ? null : thema.name }));
    kopf.append(knopf);

    const mini = el('span', 'thema-mini');
    mini.setAttribute('aria-hidden', 'true');
    const fuellung = el('span');
    fuellung.style.width = `${thema.aufgaben.length ? (thema.abgegeben / thema.aufgaben.length) * 100 : 0}%`;
    mini.append(fuellung);
    kopf.append(mini);

    if (thema.link) {
        const link = el('a', 'themen-link', '↗');
        link.href = thema.link;
        link.target = '_blank';
        link.rel = 'noopener';
        hilfe(link, `${thema.name} in der Lernplattform öffnen`);
        link.setAttribute('aria-label', `${thema.name} in der Lernplattform öffnen, neuer Tab`);
        kopf.append(link);
    }

    return kopf;
}

function aufgabenListe(aufgaben, mehrereKurse) {
    const liste = el('ul', 'kachelliste');
    aufgaben.forEach(aufgabe => {
        const eintrag = el('li');
        eintrag.append(kachel(aufgabe, mehrereKurse));
        liste.append(eintrag);
    });
    return liste;
}

function leerText(status) {
    switch (status) {
        case 'offen':     return 'Keine offenen Aufgaben — nichts liegt mehr an.';
        case 'entwurf':   return 'Keine Entwürfe — nichts hängt halbfertig herum.';
        case 'abgegeben': return 'Keine Abgabe ist noch ohne Bewertung.';
        case 'bewertet':  return 'Noch keine Aufgabe bewertet.';
        default:          return 'Hier gibt es keine Aufgaben.';
    }
}

/**
 * Kompakte Kachel: Titel auf bis zu zwei Zeilen, darunter Badges,
 * Art, Umfang und gegebenenfalls Note. Offene Aufgaben tragen kein
 * Status-Badge — "offen" ist der Normalfall, hervorgehoben wird nur,
 * was davon abweicht. Gesperrte Aufgaben sind keine Links, weil
 * Moodle dort nur eine Fehlerseite zeigt.
 */
function kachel(aufgabe, mehrereKurse) {
    const gesperrt = aufgabe.gruppe === 'gesperrt';
    const klassen = ['kachel', `kachel-${aufgabe.gruppe}`];
    if (aufgabe.schwach) klassen.push('kachel-schwach');

    const k = el(gesperrt ? 'div' : 'a', klassen.join(' '));
    if (!gesperrt) {
        k.href = `${BASIS}/mod/${aufgabe.typ}/view.php?id=${aufgabe.cmid}`;
        // Neuer Tab: Das Dashboard bleibt offen, nach der Aufgabe
        // genügt "Aktualisieren" statt eines erneuten Ladens.
        k.target = '_blank';
        k.rel = 'noopener';
    }
    hilfe(k, [aufgabe.titel, aufgabe.lerneinheit, mehrereKurse ? aufgabe.kursTitel : null]
        .filter(Boolean).join('\n'));

    const titel = el('span', 'kachel-titel');
    titel.append(document.createTextNode(aufgabe.titel));

    const fuss = el('span', 'kachel-fuss');
    badges(aufgabe).forEach(b => fuss.append(b));
    fuss.append(el('span', 'kachel-meta',
        `${aufgabe.typ === 'quiz' ? 'Test' : 'Aufgabe'} · ${formatStunden(aufgabe.stunden)} h`));

    if (aufgabe.gruppe === 'bewertet' && aufgabe.bewertung !== null) {
        const note = notenMarke(aufgabe.bewertung, modell.bilanz.notenschluessel);
        if (aufgabe.bewertungText) hilfe(note, `${aufgabe.bewertungText} (${Math.round(aufgabe.bewertung)} %)`);
        fuss.append(note);
    }

    k.append(titel, fuss);
    return k;
}

function badges(aufgabe) {
    const liste = [];

    switch (aufgabe.gruppe) {
        case 'gesperrt':
            liste.push(badge('gesperrt',
                aufgabe.freischaltung ? `ab ${kurzDatum(aufgabe.freischaltung)}` : 'Gesperrt',
                'Der Kurs ist noch nicht freigeschaltet'));
            break;
        case 'entwurf':
            liste.push(badge('entwurf', 'Entwurf', 'Angefangen, aber noch nicht abgegeben'));
            break;
        case 'abgegeben':
            liste.push(badge('abgegeben', 'Abgegeben', 'Noch nicht bewertet'));
            break;
        case 'bewertet':
            // Schwache Note: gleiche Beschriftung, nur Rost statt Grün.
            liste.push(aufgabe.schwach
                ? badge('schwach', 'Bewertet', `Bewertet mit Note ${SCHWACH_AB_NOTE} oder schlechter`)
                : badge('bewertet', 'Bewertet'));
            break;
        default:
            // Offen: kein Badge — außer der Status ist unklar, dann
            // muss man in Moodle nachsehen.
            if (aufgabe.zustand === ZUSTAND.UNBEKANNT) {
                liste.push(badge('offen', ZUSTAND_TEXT[ZUSTAND.UNBEKANNT], ZUSTAND_HINWEIS[ZUSTAND.UNBEKANNT]));
            } else {
                // Für Screenreader bleibt der Status hörbar.
                liste.push(el('span', 'nur-vorlesen', 'Offen'));
            }
    }

    return liste;
}

function badge(art, text, erklaerung) {
    const b = el('span', `badge badge-${art}`, text);
    if (erklaerung) hilfe(b, erklaerung);
    return b;
}

/**
 * Note als Fläche in der Notenfarbe mit dunkler Schrift — die Farben
 * aus dem Notenschlüssel (Gelb, Hellgrün) wären als Schriftfarbe auf
 * Weiß nicht lesbar.
 */
function notenMarke(prozent, notenschluessel, vorsatz = '') {
    const gerundet = Math.round(prozent);
    const stufe = ermittleNote(notenschluessel, gerundet);
    const marke = el('span', 'notenmarke',
        stufe ? `${vorsatz}Note ${stufe.note}` : `${vorsatz}${gerundet} %`);
    if (stufe?.farbe) marke.style.setProperty('--notenfarbe', stufe.farbe);
    hilfe(marke, stufe ? `${gerundet} % — ${stufe.name}` : `${gerundet} %`);
    return marke;
}

// ------------------------------------------------------------
// Hilfsfunktionen
// ------------------------------------------------------------

// ------------------------------------------------------------
// Hilfetexte
//
// Eigene Einblendung statt title: Der Browser-Tooltip erscheint
// unter dem Mauszeiger und wird teils von ihm verdeckt. Diese hier
// steht über dem Element (bei Platzmangel darunter), also nie unter
// dem Zeiger, und erscheint auch bei Tastaturfokus.
// ------------------------------------------------------------

const HILFE_ABSTAND = 8;
let hilfeBox = null;
let hilfeZiel = null;
let hilfeZeitgeber = null;

function hilfe(element, text) {
    if (text) element.dataset.hilfe = text;
}

function zeigeHilfe(ziel) {
    if (!hilfeBox) {
        hilfeBox = el('div', 'hilfe-box');
        hilfeBox.id = 'hilfe-box';
        hilfeBox.setAttribute('role', 'tooltip');
        document.body.append(hilfeBox);
    }
    hilfeZiel = ziel;
    hilfeBox.textContent = ziel.dataset.hilfe;
    // Erst an den Rand setzen, damit die alte Position den
    // Zeilenumbruch beim Messen nicht beeinflusst
    hilfeBox.style.top = '0px';
    hilfeBox.style.left = '0px';
    hilfeBox.classList.add('sichtbar');
    ziel.setAttribute('aria-describedby', 'hilfe-box');

    const rahmen = ziel.getBoundingClientRect();
    const box = hilfeBox.getBoundingClientRect();
    let oben = rahmen.top - box.height - HILFE_ABSTAND;
    if (oben < 4) oben = rahmen.bottom + HILFE_ABSTAND;
    const links = Math.min(
        Math.max(4, rahmen.left + rahmen.width / 2 - box.width / 2),
        window.innerWidth - box.width - 4
    );
    hilfeBox.style.top = `${oben}px`;
    hilfeBox.style.left = `${links}px`;
}

function versteckeHilfe() {
    clearTimeout(hilfeZeitgeber);
    hilfeZiel?.removeAttribute('aria-describedby');
    hilfeZiel = null;
    hilfeBox?.classList.remove('sichtbar');
}

function hilfeFuer(ereignis, verzoegerung) {
    const ziel = ereignis.target.closest?.('[data-hilfe]');
    if (ziel === hilfeZiel) return;
    versteckeHilfe();
    if (ziel) hilfeZeitgeber = setTimeout(() => zeigeHilfe(ziel), verzoegerung);
}

document.addEventListener('pointerover', e => hilfeFuer(e, 250));
document.addEventListener('focusin', e => hilfeFuer(e, 0));
document.addEventListener('focusout', versteckeHilfe);
document.addEventListener('pointerdown', versteckeHilfe);
document.addEventListener('keydown', e => { if (e.key === 'Escape') versteckeHilfe(); });
window.addEventListener('scroll', versteckeHilfe, { passive: true });

function el(tag, klasse, text) {
    const element = document.createElement(tag);
    if (klasse) element.className = klasse;
    if (text !== undefined) element.textContent = text;
    return element;
}

function kurzDatum(iso) {
    const datum = new Date(iso);
    return Number.isNaN(datum.getTime())
        ? iso
        : datum.toLocaleDateString('de-DE', { day: 'numeric', month: 'short' });
}

window.addEventListener('hashchange', () => { if (modell) zeichne(); });
aktualisierenKnopf?.addEventListener('click', starte);
starte();
