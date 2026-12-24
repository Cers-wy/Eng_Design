use std::path::Path;

pub fn extension(path: &Path) -> String {
    path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

#[cfg(test)]
mod import_tests {
    use crate::store::read_file;
    use std::fs;

    #[test]
    fn printable_file_keeps_bytes_and_requires_matching_content() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("invoice.pdf");
        let content = b"%PDF-1.7\nexample";
        fs::write(&file, content).unwrap();
        let imported = read_file(&file, true).unwrap();
        assert_eq!(imported.name, "invoice.pdf");
        assert_eq!(imported.data, content);
        fs::write(&file, b"not a PDF").unwrap();
        assert!(read_file(&file, true).is_err());
    }
}
