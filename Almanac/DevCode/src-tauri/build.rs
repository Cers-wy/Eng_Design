fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        build_invoice_ocr();
        println!("cargo:rerun-if-changed=src/dock_icon.m");
        println!("cargo:rerun-if-changed=src/prototype_capture.m");
        println!("cargo:rerun-if-changed=src/document_editor.m");
        println!("cargo:rustc-link-lib=framework=AppKit");
        println!("cargo:rustc-link-lib=framework=WebKit");
        println!("cargo:rustc-link-lib=framework=ImageIO");
        println!("cargo:rustc-link-lib=framework=CoreGraphics");
        println!("cargo:rustc-link-lib=framework=QuartzCore");
        cc::Build::new()
            .file("src/dock_icon.m")
            .file("src/prototype_capture.m")
            .file("src/document_editor.m")
            .flag("-fobjc-arc")
            .compile("almanac_dock_icon");
    }
    tauri_build::build();
}

fn build_invoice_ocr() {
    use std::{env, fs, path::PathBuf};

    println!("cargo:rerun-if-changed=src/invoice_ocr.m");
    let target = env::var("TARGET").expect("missing Cargo target");
    let directory = PathBuf::from("target/ocr");
    fs::create_dir_all(&directory).expect("cannot create OCR build directory");
    let output = directory.join(format!("almanac-ocr-{target}"));
    let status = cc::Build::new()
        .cargo_metadata(false)
        .get_compiler()
        .to_command()
        .args(["-fobjc-arc", "src/invoice_ocr.m"])
        .args(["-framework", "Foundation", "-framework", "Vision"])
        .args(["-framework", "CoreGraphics", "-framework", "ImageIO"])
        .arg("-o")
        .arg(output)
        .status()
        .expect("cannot run the OCR compiler");
    assert!(status.success(), "cannot build almanac-ocr");
}
