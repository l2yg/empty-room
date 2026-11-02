UNDERLINES = ('single', 'words', 'double', 'thick', 'dotted', 'dottedHeavy', 'dash', 'dashedHeavy', 'dashLong', 'dashLongHeavy', 'dotDash', 'dashDotHeavy', 'dotDotDash', 'dashDotDotHeavy', 'wave', 'wavyHeavy', 'wavyDouble', 'none')
INDENTS = {'indentLeft': 'left', 'indentRight': 'right', 'indentStart': 'start', 'indentEnd': 'end', 'indentFirstLine': 'firstLine', 'indentHanging': 'hanging'}
HIGHLIGHTS = ('black', 'blue', 'cyan', 'green', 'magenta', 'red', 'yellow', 'white', 'darkBlue', 'darkCyan', 'darkGreen', 'darkMagenta', 'darkRed', 'darkYellow', 'darkGray', 'lightGray', 'none')
STYLE_NAMES = ('bold', 'italic', 'strike', 'doubleStrike', 'verticalAlignment', 'fontSize', 'underline', 'color', 'fontFamily', 'highlight', 'alignment', 'spaceBefore', 'spaceAfter', 'lineSpacing', *INDENTS)
ALIGNMENTS = ('left', 'start', 'center', 'right', 'end', 'both', 'mediumKashida', 'distribute', 'numTab', 'highKashida', 'lowKashida', 'thaiDistribute')
FONT_SCRIPTS = ('ascii', 'hAnsi', 'eastAsia', 'cs')
FONT_THEMES = ('asciiTheme', 'hAnsiTheme', 'eastAsiaTheme', 'cstheme')


def valid_style(name, value):
    if name not in STYLE_NAMES:
        return False
    if value is None:
        return True
    if name == 'verticalAlignment':
        return isinstance(value, str) and value in ('baseline', 'superscript', 'subscript')
    if name == 'highlight':
        return isinstance(value, str) and value in HIGHLIGHTS
    if name in INDENTS:
        return type(value) in (int, float) and (0 if name in ('indentFirstLine', 'indentHanging') else -1584) <= value <= 1584 and abs(value * 20 - round(value * 20)) < 0.0000001
    if name == 'lineSpacing':
        return isinstance(value, dict) and set(value) == {'rule', 'value'} and value['rule'] in ('auto', 'exact', 'atLeast') and type(value['value']) is int and 0 <= value['value'] <= 31680
    if name in ('spaceBefore', 'spaceAfter'):
        return type(value) in (int, float) and 0 <= value <= 1584 and abs(value * 20 - round(value * 20)) < 0.0000001
    if name == 'fontSize':
        return type(value) in (int, float) and 1 <= value <= 400 and value * 2 == int(value * 2)
    if name == 'underline':
        return isinstance(value, str) and value in UNDERLINES
    if name == 'alignment':
        return isinstance(value, str) and value in ALIGNMENTS
    if name == 'color':
        return isinstance(value, str) and (value == 'auto' or len(value) == 6 and all(char in '0123456789abcdefABCDEF' for char in value))
    if name == 'fontFamily':
        return isinstance(value, str) and 1 <= len(value) <= 128 and value == value.strip() and all(ord(char) >= 32 and not 0x7F <= ord(char) <= 0x9F and not 0xD800 <= ord(char) <= 0xDFFF and ord(char) not in (0xFFFE, 0xFFFF) for char in value)
    return type(value) is bool
