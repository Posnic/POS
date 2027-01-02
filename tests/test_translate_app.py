"""Offline checks for the public translation importer."""
from pathlib import Path
import re
import runpy
import unittest


class TranslationSpacing(unittest.TestCase):
    def test_initial_protected_term(self):
        script = Path(__file__).resolve().parents[1] / 'scripts' / 'translate-app.py'
        separate = runpy.run_path(str(script))['separate_prefix']
        pattern = re.compile(r'AI Assist|%s')
        for original, result, expected in [
            ('AI Assist access', 'AI Assistaccès', 'AI Assist accès'),
            ('AI Assist access', 'AI Assistஅணுகல்', 'AI Assist அணுகல்'),
            ('AI Assist access', 'AI Assist accès', 'AI Assist accès'),
            ('AI Assist access', 'Accès à AI Assist', 'Accès à AI Assist'),
            ('AI Assist access', 'AI Assist, accès', 'AI Assist, accès'),
            ('AI Assist-ID', 'AI AssistID', 'AI AssistID'),
            ('%s access', '%saccès', '%saccès'),
        ]:
            with self.subTest(result=result):
                self.assertEqual(separate(original, result, pattern, ['AI Assist']), expected)


if __name__ == '__main__':
    unittest.main()
