# Migrating from `vellum-pdf` to `ridulian-pdf`

`vellum-pdf` has been renamed to `ridulian-pdf` (**Ridulian**). The public API, options, return values, and behavior are identical — no code changes are needed beyond updating the package and import name:

```bash
npm uninstall vellum-pdf && npm install ridulian-pdf
```

```js
// Before: import { renderPDF } from 'vellum-pdf';
import { renderPDF } from 'ridulian-pdf';
```
