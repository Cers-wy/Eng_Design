use std::{mem::size_of, ptr::null_mut, sync::Mutex};
use windows_sys::Win32::{
    Foundation::HWND,
    Graphics::Gdi::{
        CreateBitmap, CreateDIBSection, DeleteObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
        DIB_RGB_COLORS,
    },
    UI::WindowsAndMessaging::{
        CreateIconIndirect, DestroyIcon, SendMessageW, ICONINFO, ICON_BIG, WM_GETICON, WM_SETICON,
    },
};

struct Slot {
    default: Option<usize>,
    owned: usize,
}

// Single main window. Only a handle created here is destroyed here.
static SLOT: Mutex<Slot> = Mutex::new(Slot {
    default: None,
    owned: 0,
});

pub fn set(hwnd: HWND, rgba: Option<&[u8]>, side: u32) -> Result<(), String> {
    if hwnd.is_null() {
        return Err("应用窗口不可用。".into());
    }
    let mut slot = SLOT.lock().map_err(crate::store::error)?;
    unsafe {
        let next = match rgba {
            Some(data) => make_icon(data, side)?,
            None => slot.default.unwrap_or(0),
        };
        if slot.default.is_none() {
            slot.default = Some(SendMessageW(hwnd, WM_GETICON, ICON_BIG as usize, 0) as usize);
        }
        SendMessageW(hwnd, WM_SETICON, ICON_BIG as usize, next as isize);
        if slot.owned != 0 {
            DestroyIcon(slot.owned as _);
        }
        slot.owned = if rgba.is_some() { next } else { 0 };
    }
    Ok(())
}

unsafe fn make_icon(rgba: &[u8], side: u32) -> Result<usize, String> {
    if side != 256 || rgba.len() != (side * side * 4) as usize {
        return Err("图标像素尺寸不正确。".into());
    }
    let mut dib: BITMAPINFO = std::mem::zeroed();
    dib.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
    dib.bmiHeader.biWidth = side as i32;
    dib.bmiHeader.biHeight = -(side as i32);
    dib.bmiHeader.biPlanes = 1;
    dib.bmiHeader.biBitCount = 32;
    dib.bmiHeader.biCompression = BI_RGB;
    let mut bitmap_bits = null_mut();
    let color = CreateDIBSection(
        null_mut(),
        &dib,
        DIB_RGB_COLORS,
        &mut bitmap_bits,
        null_mut(),
        0,
    );
    if color.is_null() || bitmap_bits.is_null() {
        if !color.is_null() {
            DeleteObject(color);
        }
        return Err("无法创建 Windows 图标。".into());
    }
    for (src, dst) in rgba.chunks_exact(4).zip(
        std::slice::from_raw_parts_mut(bitmap_bits.cast::<u8>(), rgba.len()).chunks_exact_mut(4),
    ) {
        let a = src[3] as u16;
        for j in 0..3 {
            dst[j] = ((src[2 - j] as u16 * a + 127) / 255) as u8;
        }
        dst[3] = src[3];
    }
    let mut mask_pixels = [0u8; 256 * 256 / 8];
    for (i, pixel) in rgba.chunks_exact(4).enumerate() {
        if pixel[3] == 0 {
            mask_pixels[i / 8] |= 0x80 >> (i % 8);
        }
    }
    let mask = CreateBitmap(side as i32, side as i32, 1, 1, mask_pixels.as_ptr().cast());
    if mask.is_null() {
        DeleteObject(color);
        return Err("无法创建 Windows 图标遮罩。".into());
    }
    let info = ICONINFO {
        fIcon: 1,
        xHotspot: 0,
        yHotspot: 0,
        hbmMask: mask,
        hbmColor: color,
    };
    let icon = CreateIconIndirect(&info);
    DeleteObject(mask);
    DeleteObject(color);
    if icon.is_null() {
        return Err("无法创建 Windows 图标。".into());
    }
    Ok(icon as usize)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn creates_an_owned_windows_icon_from_rgba() {
        let bytes = vec![255; 256 * 256 * 4];
        let handle = unsafe { make_icon(&bytes, 256) }.expect("valid icon");
        assert_ne!(handle, 0);
        assert_ne!(unsafe { DestroyIcon(handle as _) }, 0);
        assert!(unsafe { make_icon(&bytes[..16], 256) }.is_err());
    }
}
