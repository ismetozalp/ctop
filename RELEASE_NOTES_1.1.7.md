# Cockpit Top v1.1.7

Patch release — stops Cockpit's "Ooops!" error notice from appearing when you open Cockpit Top.

- **No more "Ooops!" / "Unexpected error" notice on open or resize.** Opening Cockpit Top (and sometimes resizing the window) could make Cockpit flash its global error banner, even though the page itself kept working. The culprit was the left-column height balancer: it watched its boxes for size changes and, in the same breath, resized them again — a feedback loop the browser reports as `ResizeObserver loop completed with undelivered notifications` and Cockpit treats as an uncaught page error. The balancer now runs on the next animation frame, outside that delivery cycle, so the loop never forms and the notice is gone. Thanks to **@Dologan** for the clear report and the fix (#1).

**Full changelog:** https://github.com/ismetozalp/ctop/compare/v1.1.6...v1.1.7
