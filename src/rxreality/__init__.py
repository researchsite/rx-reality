"""RxReality: CMS NADAC data to a compact drugs.json for the static page in site/rx-reality/."""

from pathlib import Path
from typing import Annotated

import typer

from rxreality.build import build_nadac
from rxreality.errors import BuildError

app = typer.Typer(help="RxReality data tools.", no_args_is_help=True)


@app.callback()
def _root() -> None:
    """RxReality data tools."""


@app.command("build-nadac")
def build_nadac_command(
    out: Annotated[Path, typer.Option(help="Where to write the file. Experiments use data/cache/<name>.json.")] = Path("data/drugs.json"),
    from_csv: Annotated[Path | None, typer.Option(help="Use this local NADAC CSV instead of downloading the latest one.")] = None,
) -> None:
    """Download the latest CMS NADAC CSV and write drugs.json. On any problem the output file is left untouched."""
    try:
        data, stats = build_nadac(out, from_csv)
    except (BuildError, OSError) as e:  # OSError: no temp space, unwritable folder, anything the build did not wrap
        typer.echo(f"Error: {e}", err=True)
        raise typer.Exit(1) from None
    typer.echo(f"Wrote {out}: {data['count']} drugs, as of {data['as_of']}.")
    for note in stats.notes():
        typer.echo(note)


def main() -> None:
    app()
