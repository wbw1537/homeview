# HomeView development

The product interface is defined in `docs/PROTOCOL.md`. Update the shared schemas together with the XML parser, the runtime, and the Vue consumer when changing the wire contract. Run the focused tests and build before packaging a release.

Development starts on loopback with deterministic mock fixtures. Keep production credentials out of the build, browser, and repository. Deployment on NodeDeck follows the My_Server operating contract and an exact change request for the intended target.
