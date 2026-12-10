# Supplemental licence text

`abstract-logging@2.0.1` declares MIT in its published `package.json` and links
to `http://jsumners.mit-license.org/` from its README; its package contains no
standalone licence file. That website was unavailable during the P1.1 check.
The [upstream licence site's author record](https://github.com/remy/mit-license/blob/master/users/jsumners.json)
identifies the copyright holder as James Sumners and specifies no year.

`abstract-logging.txt` supplies the standard MIT text with that attribution,
without inventing a copyright year. It is a supplemental notice reconstructed
from the package's MIT declaration, not a verbatim licence file from the tarball.
The notice generator includes it for this exact package version only. Other
missing licence files fail the check. The P8.4 audit rechecked the live site and
the remy record: both are reachable and identify James Sumners. The site's
current page shows a 2026 copyright year, but the published record carries no
year, so the supplemental text deliberately remains year-free.

`drizzle-orm@0.45.4` declares Apache-2.0 but omits a standalone licence file from
its npm tarball. `drizzle-orm.txt` contains the
[upstream LICENSE at the exact 0.45.4 release commit](https://github.com/drizzle-team/drizzle-orm/blob/eab8bedbb65d5429c54e612ddbd88aa23091d398/LICENSE).
The text's trailing whitespace and line endings are normalized. The commit was
resolved from the official repository's `0.45.4` tag. No upstream
NOTICE file was present at that revision. The generator uses this file only for
that exact package version. The P8.4 audit rechecked the exact commit; the
licence text matches this file apart from leading-whitespace normalisation. `pg-types@2.2.0` and `pgpass@1.0.5` include complete MIT
licence sections in their shipped READMEs; the generator preserves those sections.

`@epic-web/invariant@1.0.0` declares MIT and credits Kent C. Dodds in its
published package metadata. Its tarball and the [exact published source commit](https://github.com/epicweb-dev/invariant/tree/547be2246d3c39f8ca44dd0502b1aa70bf4378af)
omit a licence file; the README declares MIT and its LICENSE link returns 404.
`epic-web-invariant.txt` supplies the standard MIT text with the declared author's
attribution and no invented year. It is a reconstructed supplemental notice,
not a verbatim upstream file. The generator uses it only for this exact version.
The P8.4 audit rechecked the exact commit: `LICENSE` still returns 404 at that
revision and the README still declares MIT, so the supplemental text remains
valid.
