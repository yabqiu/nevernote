use std::{
    io::{Seek, Write},
    path::Path,
    process::Command,
};

pub fn format(dir: &Path, lang: &str, source: &str) -> Result<String, String> {
    let tools = dir.join("formatters");
    let (name, args): (&str, &[&str]) = match lang {
        "terraform" => ("terraform", &["fmt", "-no-color", "-"]),
        "java" => (
            "clang_format/data/bin/clang-format",
            &[
                "--style=Google",
                "--assume-filename=Note.java",
                "--fail-on-incomplete-format",
            ],
        ),
        "cpp" => (
            "clang_format/data/bin/clang-format",
            &[
                "--style=Google",
                "--assume-filename=Note.cpp",
                "--fail-on-incomplete-format",
            ],
        ),
        "csharp" => (
            "clang_format/data/bin/clang-format",
            &[
                "--style=Microsoft",
                "--assume-filename=Note.cs",
                "--fail-on-incomplete-format",
            ],
        ),
        "python" => ("bin/ruff", &["format", "--isolated", "--no-cache", "-"]),
        "rust" => ("rustfmt", &["--edition", "2024", "--emit", "stdout"]),
        "scala" => (
            "scalafmt",
            &[
                "--stdin",
                "--assume-filename",
                "Note.scala",
                "--config-str",
                "version=\"3.11.5\",runner.dialect=scala3",
            ],
        ),
        _ => return Err("Unsupported language".into()),
    };
    let bin = Path::new(name).file_name().unwrap();
    let path = [
        tools.join(name),
        Path::new("/opt/homebrew/bin").join(bin),
        Path::new("/usr/local/bin").join(bin),
        dir.parent().unwrap_or(dir).join(".cargo/bin").join(bin),
    ]
    .into_iter()
    .map(|p| {
        if cfg!(windows) {
            p.with_extension("exe")
        } else {
            p
        }
    })
    .find(|p| p.is_file())
    .ok_or_else(|| format!("{} is not installed", bin.to_string_lossy()))?;
    let mut input = tempfile::tempfile().map_err(|e| e.to_string())?;
    input
        .write_all(source.as_bytes())
        .and_then(|_| input.rewind())
        .map_err(|e| e.to_string())?;
    let mut command = Command::new(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let out = command
        .current_dir(if cfg!(windows) { dir } else { Path::new("/") })
        .env("CHECKPOINT_DISABLE", "1")
        .env_remove("TF_CLI_ARGS")
        .env_remove("TF_CLI_ARGS_fmt")
        .args(args)
        .stdin(input)
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() || out.stdout.is_empty() {
        return Err("Check the syntax and language.".into());
    }
    String::from_utf8(out.stdout).map_err(|e| e.to_string())
}

#[test]
#[ignore = "requires installed native formatters"]
fn native_languages() {
    let dir = std::path::PathBuf::from(std::env::var_os("HOME").unwrap()).join(".nevernote");
    for (lang, source) in [
        ("java", "class A{int x=1;}"),
        ("cpp", "int main(){int x=1;}"),
        ("csharp", "class A{int x=1;}"),
        ("python", "x=1"),
        ("terraform", "locals {\nx=1\n}"),
        ("rust", "fn main(){let x=1;}"),
        ("scala", "object A{val x=1}"),
    ] {
        let formatted = format(&dir, lang, source).unwrap();
        assert!(formatted.contains("x = 1"), "{lang}: {formatted}");
    }
}
