use crate::{error, Result};
use tauri::ipc::Response;

#[derive(serde::Deserialize)]
pub struct CaptureRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[tauri::command]
pub async fn capture_prototype(
    window: tauri::WebviewWindow,
    rect: CaptureRect,
) -> Result<Response> {
    if [rect.x, rect.y, rect.width, rect.height]
        .iter()
        .any(|value| !value.is_finite() || *value < 0.0 || *value > 8192.0)
        || rect.width < 1.0
        || rect.height < 1.0
    {
        return Err("原型预览区域不可见".into());
    }
    capture(window, rect).await.map(Response::new)
}

#[cfg(target_os = "macos")]
async fn capture(window: tauri::WebviewWindow, rect: CaptureRect) -> Result<Vec<u8>> {
    use std::{ffi::c_void, sync::mpsc, time::Duration};

    type Callback = unsafe extern "C" fn(*mut c_void, *const u8, usize);
    type Sender = mpsc::Sender<Result<Vec<u8>>>;
    extern "C" {
        fn almanac_capture_prototype(
            webview: *mut c_void,
            x: f64,
            y: f64,
            width: f64,
            height: f64,
            context: *mut c_void,
            callback: Callback,
        );
    }
    unsafe extern "C" fn finish(context: *mut c_void, bytes: *const u8, length: usize) {
        let sender = unsafe { Box::from_raw(context.cast::<Sender>()) };
        let result = if bytes.is_null() || length == 0 {
            Err("无法截取原型，请确认预览仍在窗口内".into())
        } else {
            Ok(unsafe { std::slice::from_raw_parts(bytes, length) }.to_vec())
        };
        let _ = sender.send(result);
    }

    let (sender, receiver) = mpsc::channel();
    window
        .with_webview(move |view| {
            let context = Box::into_raw(Box::new(sender)).cast();
            unsafe {
                almanac_capture_prototype(
                    view.inner(),
                    rect.x,
                    rect.y,
                    rect.width,
                    rect.height,
                    context,
                    finish,
                );
            }
        })
        .map_err(error)?;
    tauri::async_runtime::spawn_blocking(move || {
        receiver
            .recv_timeout(Duration::from_secs(10))
            .map_err(|_| "原型截图超时，请重试")?
    })
    .await
    .map_err(error)?
}

#[cfg(target_os = "windows")]
async fn capture(window: tauri::WebviewWindow, rect: CaptureRect) -> Result<Vec<u8>> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::{sync::mpsc, time::Duration};
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::{w, PCWSTR};

    let parameters = serde_json::json!({
        "format": "png", "captureBeyondViewport": false,
        "clip": {"x": rect.x, "y": rect.y, "width": rect.width, "height": rect.height, "scale": 1}
    })
    .to_string()
    .encode_utf16()
    .chain(std::iter::once(0))
    .collect::<Vec<u16>>();
    let (send, receive) = mpsc::channel();
    window
        .with_webview(move |view| {
            let completion = send.clone();
            let callback = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                move |result, response| {
                    let parsed = result.map_err(error).and_then(|_| {
                        let response: serde_json::Value =
                            serde_json::from_str(&response).map_err(error)?;
                        let encoded = response["data"].as_str().ok_or("原型截图不完整")?;
                        STANDARD.decode(encoded).map_err(error)
                    });
                    let _ = completion.send(parsed);
                    Ok(())
                },
            ));
            let result = unsafe { view.controller().CoreWebView2() }.and_then(|webview| unsafe {
                webview.CallDevToolsProtocolMethod(
                    w!("Page.captureScreenshot"),
                    PCWSTR(parameters.as_ptr()),
                    &callback,
                )
            });
            if let Err(failure) = result {
                let _ = send.send(Err(error(failure)));
            }
        })
        .map_err(error)?;
    tauri::async_runtime::spawn_blocking(move || {
        receive
            .recv_timeout(Duration::from_secs(10))
            .map_err(|_| "原型截图超时，请重试")?
    })
    .await
    .map_err(error)?
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
async fn capture(_window: tauri::WebviewWindow, _rect: CaptureRect) -> Result<Vec<u8>> {
    Err("当前平台暂不支持原型截图".into())
}
