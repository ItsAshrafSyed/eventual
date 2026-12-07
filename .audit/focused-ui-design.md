# Thesis-first UI

Keep Overview and Theses as primary navigation. Reuse existing index, history, market discovery and diagnostics components as contextual tools. Hiding sidebar links alone leaves the market dashboard and disconnected builders intact, so it is rejected.

Overview shows actual theses first and optional price context. Theses contains secondary Theses, Indexes and History views. Discovery opens from a condition or index constituent; selection returns to the originating draft. Creating an index from a condition preserves the draft and selects the saved immutable version.

One existing dialog owns the active panel. A condition target tracks an index created within a thesis; a market target tracks discovery within either builder. Back and Escape return to the parent builder. Existing data validation, immutable policies and execution controls remain unchanged.

- [ ] Implement contextual navigation and draft return paths.
- [ ] Typecheck, lint, existing tests and production build.
- [ ] Local browser checks for navigation, builder return paths and mobile layout.
- [ ] Independent review and commit.
