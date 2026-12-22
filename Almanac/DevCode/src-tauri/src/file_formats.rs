use std::path::{Path, PathBuf};

const PREFIX: &str = "eng";

/// EngDesign reserves the eng prefix for every nonempty file extension.
/// Strip exactly one prefix; no registry or content conversion is needed.
pub fn extension(path: &Path) -> String {
    let raw = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match raw.strip_prefix(PREFIX) {
        Some(standard) if !standard.is_empty() => standard.to_owned(),
        _ => raw,
    }
}

pub fn standard_name(name: &str) -> String {
    let path = Path::new(name);
    let raw = path.extension().and_then(|s| s.to_str()).unwrap_or("");
    let standard = extension(path);
    if !raw.eq_ignore_ascii_case(&standard) {
        if let Some(stem) = name.strip_suffix(raw) {
            return format!("{stem}{standard}");
        }
    }
    name.to_owned()
}

/// Map the logical filename to its on-disk EngDesign name, without touching bytes.
/// Unknown extensions are also prefixed; an extensionless filename is unchanged.
pub fn storage_path(path: &Path) -> PathBuf {
    let raw = path.extension().and_then(|s| s.to_str()).unwrap_or("");
    if raw.is_empty() {
        return path.to_owned();
    }
    path.with_extension(format!("{PREFIX}{}", extension(path)))
}

pub fn uses_managed_names(database: &Path) -> bool {
    database.extension().is_some_and(|ext| ext == "engsqlite")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn storage_names_preserve_paths_and_are_idempotent_for_any_extension() {
        let formats: Vec<&str> =
            serde_json::from_str(include_str!("../../src/core/file-formats.json")).unwrap();
        for standard in formats.into_iter().chain([
            "step",
            "dwg",
            "psd",
            "odt",
            "custom42",
            "parquet",
            "未知格式",
            "eng",
        ]) {
            let input = PathBuf::from(format!("assets/sample.{standard}"));
            let managed = PathBuf::from(format!("assets/sample.eng{standard}"));
            assert_eq!(storage_path(&input), managed);
            assert_eq!(storage_path(&managed), managed);
            assert_eq!(extension(&managed), standard);
            assert_eq!(
                standard_name(managed.to_str().unwrap()),
                input.to_str().unwrap()
            );
        }
        assert_eq!(
            storage_path(Path::new("archive.tar.gz")),
            Path::new("archive.tar.enggz")
        );
        assert_eq!(storage_path(Path::new("README")), Path::new("README"));
        assert_eq!(
            storage_path(Path::new(".gitignore")),
            Path::new(".gitignore")
        );
        assert_eq!(storage_path(Path::new("pic.PNG")), Path::new("pic.engpng"));
    }

    #[test]
    fn alias_decoding_only_changes_the_last_extension() {
        assert_eq!(extension(Path::new("file.engunknown")), "unknown");
        assert_eq!(extension(Path::new("file.engengpdf")), "engpdf");
        assert_eq!(standard_name("file.ENGCUSTOM"), "file.custom");
        assert_eq!(standard_name("file.PDF"), "file.PDF");
        assert_eq!(standard_name("file.engpdf.exe"), "file.engpdf.exe");
        assert_eq!(extension(Path::new(".engpdf")), "");
    }
}

#[cfg(test)]
mod import_tests {
    use crate::store::read_file;
    use std::fs;

    #[test]
    fn printable_alias_keeps_bytes_and_requires_matching_content() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("invoice.engpdf");
        let content = b"%PDF-1.7\nexample";
        fs::write(&file, content).unwrap();
        let imported = read_file(&file, true).unwrap();
        assert_eq!(imported.name, "invoice.pdf");
        assert_eq!(imported.data, content);
        fs::write(&file, b"not a PDF").unwrap();
        assert!(read_file(&file, true).is_err());
    }
}
