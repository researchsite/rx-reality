"""The one error the build raises: the CLI prints it as `Error: ...` and exits 1 (AGENTS.md rule 4)."""


class BuildError(Exception):
    """A download, CSV or output problem that must stop the build without touching the output file."""
