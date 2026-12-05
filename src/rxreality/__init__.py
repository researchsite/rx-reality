"""RxReality: CMS NADAC data to a compact drugs.json for the static page in site/rx-reality/."""

import typer

app = typer.Typer(help="RxReality data tools.", no_args_is_help=True)


@app.callback()
def _root() -> None:
    """RxReality data tools (the commands are added by the build issues; see README)."""


def main() -> None:
    app()
