"""Everyday names for measures named after anatomical landmarks. A Python port of site/js/plainnames.js, so the API finds
"shoulder height" (Acromion height) and the other landmark measures by the words people use, exactly as the website does.
tests/test_core.py checks this port against the JavaScript on every measure key.
"""
from __future__ import annotations

import re

# Harmonized measures: the everyday name, written to tell apart the measures it could be confused with (standing / sitting, bone / muscle).
PLAIN = {
    "stature": "Standing height (body height)",
    "mass": "Body weight",
    "cervicale_height": "Neck base height, standing",
    "acromion_height": "Shoulder height, standing",
    "suprasternale_height": "Breastbone top height, standing",
    "iliocristale_height": "Hip crest height, standing",
    "trochanterion_height": "Hip joint height, standing",
    "crotch_height": "Inside leg height, standing",
    "sitting_height": "Seat to top of the head",
    "eye_height_sitting": "Eye height above the seat",
    "acromion_height_sitting": "Shoulder height, sitting (above the seat)",
    "elbow_rest_height": "Elbow height above the seat",
    "thigh_clearance": "Thigh thickness, sitting",
    "knee_height_sitting": "Knee height, sitting (floor to top of the knee)",
    "popliteal_height": "Seat height (floor to the back of the knee)",
    "buttock_knee_length": "Seat back to front of the knee",
    "buttock_popliteal_length": "Seat depth (seat back to the back of the knee)",
    "abdominal_depth_sitting": "Belly depth, sitting",
    "biacromial_breadth": "Shoulder width, bone to bone",
    "bideltoid_breadth": "Shoulder width, widest (across the deltoid muscles)",
    "forearm_forearm_breadth": "Elbow to elbow width, sitting",
    "bicristal_breadth": "Hip bone width",
    "waist_circumference": "Waist circumference at the navel",
    "shoulder_elbow_length": "Upper arm length (shoulder to elbow tip, elbow bent)",
    "acromion_radiale_length": "Upper arm length (shoulder tip to elbow)",
    "radiale_stylion_length": "Forearm length (elbow to wrist)",
    "sleeve_outseam": "Sleeve length (shoulder tip to wrist)",
    "shoulder_length": "Shoulder length (neck to shoulder tip)",
    "thumbtip_reach": "Forward reach (wall to thumb tip)",
    "span": "Arm span (fingertip to fingertip)",
    "hand_breadth": "Hand width at the knuckles",
    "hand_circumference": "Hand girth at the knuckles",
    "bizygomatic_breadth": "Face width at the cheekbones",
    "menton_sellion_length": "Face length (chin to nose bridge)",
    "interpupillary_breadth": "Distance between the pupils",
}

# Landmark words in the as-published measure names ("other:axilla_height") and their everyday words.
LANDMARKS = {
    "acromion": "shoulder tip", "acromial": "shoulder tip", "acromiale": "shoulder tip", "biacromial": "shoulder width",
    "bideltoid": "shoulder width", "axilla": "armpit", "axillary": "armpit", "scye": "armhole", "interscye": "between the armholes",
    "cervicale": "neck base", "nuchale": "nape", "suprasternale": "breastbone top", "suprasternal": "breastbone top", "thelion": "nipple",
    "bustpoint": "nipple", "omphalion": "navel", "iliocristale": "hip crest", "iliac": "hip crest", "bicristal": "hip width",
    "trochanterion": "hip joint", "trochanteric": "hip joint", "trochanter": "hip joint", "scrotale": "crotch", "gluteal": "buttock",
    "popliteal": "back of the knee", "patella": "kneecap", "tibiale": "knee joint", "tibial": "knee joint", "malleolus": "ankle bone",
    "sphyrion": "inner ankle", "radiale": "elbow", "olecranon": "elbow tip", "stylion": "wrist", "metacarpale": "knuckles",
    "dactylion": "fingertip", "vertex": "top of the head", "menton": "chin", "sellion": "nose bridge", "tragion": "ear opening",
    "bitragion": "ear to ear", "gonion": "jaw angle", "bigonial": "jaw width", "zygion": "cheekbone", "bizygomatic": "face width",
    "glabella": "between the brows", "ectocanthus": "outer eye corner", "endocanthus": "inner eye corner", "pronasale": "nose tip",
    "subnasale": "base of the nose", "stomion": "mouth", "infraorbitale": "below the eye", "inion": "back of the skull",
    "opisthocranion": "back of the head", "interpupillary": "between the pupils",
}


def _words(key: str) -> list:
    return [w for w in key.removeprefix("other:").split("_") if w]


# "<landmark> height" (axilla_height, lateral_malleolus_height, patella_top_height, cervicale_height_sitting) reads well with the
# everyday word in place of the landmark: "Armpit height". Other names keep their words and get a glossary note instead.
_HEIGHT = re.compile(r"((?:lateral|medial)_)?([a-z]+)(_(?:top|bottom))?_height(_sitting|_standing)?")


def plain_name(key: str) -> str:
    """The measure in plain words, or "" when its name is already plain: an everyday name ("Shoulder height, standing" for Acromion height),
    or for other as-published names a note of what their landmark words mean ("scrotale = crotch · cervicale = neck base")."""
    if key in PLAIN:
        return PLAIN[key]
    if not key.startswith("other:"):
        return ""
    m = _HEIGHT.fullmatch(key[6:])
    if m and m[2] in LANDMARKS:
        s = f"{m[1][:-1] + ' ' if m[1] else ''}{LANDMARKS[m[2]]}{m[3].replace('_', ' ') if m[3] else ''} height{', ' + m[4][1:] if m[4] else ''}"
        return s[:1].upper() + s[1:]
    return " · ".join(f"{w} = {LANDMARKS[w]}" for w in dict.fromkeys(_words(key)) if w in LANDMARKS)


def plain_words(key: str) -> str:
    """Extra words a search should find a measure by: its plain name and the everyday words of every landmark in its key."""
    return " ".join([plain_name(key), *(LANDMARKS[w] for w in _words(key) if w in LANDMARKS)]).lower()
