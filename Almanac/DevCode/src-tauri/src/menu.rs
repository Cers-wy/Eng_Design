use tauri::{
    menu::{
        AboutMetadata, Menu, MenuItem, PredefinedMenuItem as Item, Submenu, HELP_SUBMENU_ID,
        WINDOW_SUBMENU_ID,
    },
    AppHandle, Runtime,
};

pub fn chinese<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let package = app.package_info();
    let about = AboutMetadata {
        name: Some(package.name.clone()),
        version: Some(package.version.to_string()),
        copyright: app.config().bundle.copyright.clone(),
        authors: app
            .config()
            .bundle
            .publisher
            .clone()
            .map(|publisher| vec![publisher]),
        ..Default::default()
    };

    #[cfg(target_os = "macos")]
    let application = Submenu::with_items(
        app,
        &package.name,
        true,
        &[
            &Item::about(app, Some("关于 Almanac"), Some(about))?,
            &Item::separator(app)?,
            &Item::services(app, Some("服务"))?,
            &Item::separator(app)?,
            &Item::hide(app, Some("隐藏 Almanac"))?,
            &Item::hide_others(app, Some("隐藏其他应用"))?,
            &Item::show_all(app, Some("显示全部"))?,
            &Item::separator(app)?,
            &MenuItem::with_id(
                app,
                "almanac-quit",
                "退出 Almanac",
                true,
                Some("CmdOrCtrl+Q"),
            )?,
        ],
    )?;
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let file = Submenu::with_items(
        app,
        "文件",
        true,
        &[
            &Item::close_window(app, Some("关闭窗口"))?,
            #[cfg(target_os = "windows")]
            &Item::quit(app, Some("退出 Almanac"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "编辑",
        true,
        &[
            &Item::undo(app, Some("撤销"))?,
            &Item::redo(app, Some("重做"))?,
            &Item::separator(app)?,
            &Item::cut(app, Some("剪切"))?,
            &Item::copy(app, Some("复制"))?,
            &Item::paste(app, Some("粘贴"))?,
            &Item::select_all(app, Some("全选"))?,
        ],
    )?;
    #[cfg(target_os = "macos")]
    let view = Submenu::with_items(
        app,
        "显示",
        true,
        &[&Item::fullscreen(app, Some("切换全屏"))?],
    )?;
    let window = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "窗口",
        true,
        &[
            &Item::minimize(app, Some("最小化"))?,
            &Item::maximize(app, Some("缩放"))?,
            #[cfg(target_os = "macos")]
            &Item::separator(app)?,
            &Item::close_window(app, Some("关闭窗口"))?,
        ],
    )?;
    let help = Submenu::with_id_and_items(
        app,
        HELP_SUBMENU_ID,
        "帮助",
        true,
        &[
            #[cfg(not(target_os = "macos"))]
            &Item::about(app, Some("关于 Almanac"), Some(about))?,
        ],
    )?;
    Menu::with_items(
        app,
        &[
            #[cfg(target_os = "macos")]
            &application,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            &file,
            &edit,
            #[cfg(target_os = "macos")]
            &view,
            &window,
            &help,
        ],
    )
}
