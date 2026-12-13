//! Build script for `kettu-remote-desktop`.
//! On macOS, compiles `native/macos/KettuRDBridge.swift` into a static archive and links Apple
//! frameworks (ScreenCaptureKit, VideoToolbox, CoreGraphics, ImageIO, AppKit) and Swift runtime.

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=native/macos/KettuRDBridge.swift");

    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os == "macos" {
        build_macos_swift_bridge();
    }
}

fn build_macos_swift_bridge() {
    use std::path::PathBuf;
    use std::process::Command;

    let out_dir = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR not set"));
    let target_arch = std::env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_else(|_| "aarch64".into());
    let swift_arch = match target_arch.as_str() {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        other => panic!("Unsupported macOS architecture for Swift bridge: {other}"),
    };
    let swift_target = format!("{swift_arch}-apple-macos13.0");
    let swift_src = PathBuf::from("native/macos/KettuRDBridge.swift");
    let obj_path = out_dir.join("KettuRDBridge.o");
    let lib_path = out_dir.join("libkettu_rd_macos.a");

    // 1. Compile Swift bridge into a single native object file.
    let status = Command::new("xcrun")
        .args([
            "--sdk",
            "macosx",
            "swiftc",
            "-O",
            "-swift-version",
            "5",
            "-parse-as-library",
            "-emit-object",
            "-target",
            &swift_target,
            swift_src.to_str().expect("utf8 swift_src"),
            "-o",
            obj_path.to_str().expect("utf8 obj_path"),
        ])
        .status()
        .expect("Failed to execute `xcrun swiftc` — ensure Xcode Command Line Tools are installed");
    assert!(
        status.success(),
        "xcrun swiftc failed compiling KettuRDBridge.swift for {swift_target}"
    );

    // 2. Archive into a static library for rustc linking.
    if lib_path.exists() {
        let _ = std::fs::remove_file(&lib_path);
    }
    let ar_status = Command::new("ar")
        .args([
            "rcs",
            lib_path.to_str().expect("utf8 lib_path"),
            obj_path.to_str().expect("utf8 obj_path"),
        ])
        .status()
        .expect("Failed to execute `ar`");
    assert!(ar_status.success(), "ar rcs failed creating libkettu_rd_macos.a");

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=kettu_rd_macos");

    // 3. Query Swift runtime library search paths and compatibility libraries dynamically so
    // builds succeed cleanly across Xcode versions and GitHub Actions macOS runners.
    let target_info = Command::new("xcrun")
        .args([
            "--sdk",
            "macosx",
            "swiftc",
            "-target",
            &swift_target,
            "-print-target-info",
        ])
        .output()
        .expect("Failed to query swiftc -print-target-info");
    assert!(
        target_info.status.success(),
        "swiftc -print-target-info failed"
    );
    let info_str = String::from_utf8_lossy(&target_info.stdout);

    for path in extract_json_string_array(&info_str, "runtimeLibraryPaths") {
        println!("cargo:rustc-link-search=native={path}");
    }
    for lib in extract_json_field_strings(&info_str, "libraryName") {
        println!("cargo:rustc-link-lib={lib}");
    }

    // Ensure macOS system Swift runtime in dyld shared cache is always discoverable.
    println!("cargo:rustc-link-search=native=/usr/lib/swift");
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");

    // Link Apple system frameworks used by KettuRDBridge.swift.
    for framework in [
        "Foundation",
        "AppKit",
        "ApplicationServices",
        "CoreFoundation",
        "CoreGraphics",
        "CoreMedia",
        "CoreVideo",
        "ImageIO",
        "UniformTypeIdentifiers",
        "VideoToolbox",
        "ScreenCaptureKit",
    ] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}

/// Minimal dependency-free extractor for a JSON array of strings (e.g. `"runtimeLibraryPaths": [...]`).
fn extract_json_string_array(json: &str, key: &str) -> Vec<String> {
    let needle = format!("\"{key}\"");
    let Some(start) = json.find(&needle) else {
        return Vec::new();
    };
    let rest = &json[start + needle.len()..];
    let Some(open) = rest.find('[') else {
        return Vec::new();
    };
    let rest = &rest[open + 1..];
    let Some(close) = rest.find(']') else {
        return Vec::new();
    };
    let inner = &rest[..close];
    extract_quoted_strings(inner)
}

/// Extracts all string values for repeated `"<key>": "<value>"` occurrences in JSON text.
fn extract_json_field_strings(json: &str, key: &str) -> Vec<String> {
    let needle = format!("\"{key}\"");
    let mut out = Vec::new();
    let mut slice = json;
    while let Some(pos) = slice.find(&needle) {
        slice = &slice[pos + needle.len()..];
        if let Some(colon) = slice.find(':') {
            slice = &slice[colon + 1..];
            let trimmed = slice.trim_start();
            if let Some(after_quote) = trimmed.strip_prefix('"') {
                if let Some(end_quote) = after_quote.find('"') {
                    out.push(after_quote[..end_quote].to_string());
                    slice = &after_quote[end_quote + 1..];
                }
            }
        }
    }
    out
}

fn extract_quoted_strings(slice: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = slice;
    while let Some(start) = rest.find('"') {
        rest = &rest[start + 1..];
        let mut val = String::new();
        let mut chars = rest.chars();
        let mut consumed = 0usize;
        while let Some(ch) = chars.next() {
            consumed += ch.len_utf8();
            if ch == '\\' {
                if let Some(esc) = chars.next() {
                    consumed += esc.len_utf8();
                    val.push(esc);
                }
            } else if ch == '"' {
                out.push(val);
                break;
            } else {
                val.push(ch);
            }
        }
        rest = &rest[consumed..];
    }
    out
}
