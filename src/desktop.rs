use serde_json::{Value, json};
use std::{collections::HashMap, path::PathBuf};
use tao::{
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget},
    window::{Window, WindowBuilder, WindowId},
};

enum Message {
    Database(DatabaseAction),
    Request(WindowId, Value),
    Reply(WindowId, Value),
    Settings,
    NewNote,
    ImportMarkdown,
    MarkdownDrop(WindowId, Vec<PathBuf>),
    MarkdownHover(WindowId, bool),
}
struct View {
    web: wry::WebView,
    window: Window,
    note: Option<String>,
}
impl View {
    fn create(
        events: &EventLoopWindowTarget<Message>,
        proxy: EventLoopProxy<Message>,
        note: Option<String>,
        title: &str,
    ) -> Result<Self, String> {
        let window = WindowBuilder::new()
            .with_title(title)
            .with_inner_size(tao::dpi::LogicalSize::new(
                if note.is_some() { 840 } else { 1120 },
                760,
            ))
            .build(events)
            .map_err(|e| e.to_string())?;
        let id = window.id();
        let drag_proxy = proxy.clone();
        let dragging = std::cell::Cell::new(false);
        let web = wry::WebViewBuilder::new()
            .with_drag_drop_handler(move |event| {
                use wry::DragDropEvent;
                let valid = |paths: &[PathBuf]| {
                    !paths.is_empty()
                        && paths.iter().all(|path| {
                            path.extension().and_then(|s| s.to_str()).is_some_and(|s| {
                                matches!(
                                    s.to_ascii_lowercase().as_str(),
                                    "md" | "markdown" | "mdown"
                                )
                            })
                        })
                };
                match event {
                    DragDropEvent::Enter { paths, .. } => {
                        dragging.set(valid(&paths));
                        if dragging.get() {
                            let _ = drag_proxy.send_event(Message::MarkdownHover(id, true));
                        }
                        dragging.get()
                    }
                    DragDropEvent::Over { .. } => dragging.get(),
                    DragDropEvent::Drop { paths, .. } if valid(&paths) => {
                        dragging.set(false);
                        let _ = drag_proxy.send_event(Message::MarkdownDrop(id, paths));
                        true
                    }
                    _ => {
                        let handled = dragging.replace(false);
                        if handled {
                            let _ = drag_proxy.send_event(Message::MarkdownHover(id, false));
                        }
                        handled
                    }
                }
            })
            .with_initialization_script(format!("window.standaloneNote = {};", json!(note)))
            .with_html(include_str!("index.html").replace("/*bundle*/", include_str!("bundle.js")))
            .with_navigation_handler(|url| url == "about:blank")
            .with_ipc_handler(move |req| {
                if let Ok(msg) = serde_json::from_str(req.body()) {
                    let _ = proxy.send_event(Message::Request(id, msg));
                }
            })
            .build(&window)
            .map_err(|e| e.to_string())?;
        Ok(Self { web, window, note })
    }
    fn receive(&self, reply: &Value) {
        let _ = self.web.evaluate_script(&format!("receive({reply})"));
    }
}

pub fn run(default_path: PathBuf) {
    let mut path = default_path.clone();
    let mut syncing = 0usize;
    let mut new_note_on_load = None;
    let events = EventLoopBuilder::<Message>::with_user_event().build();
    let proxy = events.create_proxy();
    let main = View::create(&events, proxy.clone(), None, "Nevernote").unwrap();
    let mut views = HashMap::from([(main.window.id(), main)]);
    let mut import_files = HashMap::new();
    let mut store = super::storage::Store::default();
    #[cfg(target_os = "macos")]
    let _menu_target = install_menu(proxy.clone());
    events.run(move |event, target, flow| {
        *flow = ControlFlow::Wait;
        let (id, reply, changes) = match event {
            #[cfg(target_os = "macos")]
            Event::NewEvents(tao::event::StartCause::Init) => return set_dock_icon(),
            Event::UserEvent(Message::Database(action)) => {
                let Some(file) = database_path(action, &default_path) else { return };
                if matches!(action, DatabaseAction::Backup) {
                    match store.backup(&file) {
                        Ok(()) => database_alert("Backup saved", &file.display().to_string(), false),
                        Err(e) => database_alert("Backup failed", &e.to_string(), false),
                    };
                    return;
                }
                if syncing > 0 {
                    database_alert("Sync in progress", "Try again when sync finishes.", false);
                    return;
                }
                if file.canonicalize().is_ok_and(|p| Some(p) == path.canonicalize().ok()) {
                    database_alert("Database already open", &file.display().to_string(), false);
                    return;
                }
                let next = match super::storage::Store::open_existing(&file) {
                    Ok(db) => db,
                    Err(e) => {
                        database_alert("Cannot open database", &e.to_string(), false);
                        return;
                    }
                };
                if !database_alert("Switch databases?", &format!("{}\n\nCurrent note windows will close. Finish any open dialogs first. Edits will be saved directly to this file. Nevernote returns to the default database on restart.",file.display()), true) {return;}
                let title = if file == default_path { "Nevernote".to_owned() } else {format!("Nevernote — {}",file.display())};
                match View::create(target,proxy.clone(),None,&title) {
                    Ok(main) => {
                        views = HashMap::from([(main.window.id(),main)]);
                        import_files.clear();
                        path = file;
                        store = next;
                    }
                    Err(e) => {database_alert("Cannot open window",&e,false);}
                }
                return;
            }
            Event::UserEvent(Message::NewNote) => {
                if let Some(main) = views.values().find(|v| v.note.is_none()) {
                    main.window.set_minimized(false);
                    main.window.set_focus();
                    let _ = main.web.evaluate_script("window.createNote?.()");
                } else {
                    // Only standalone note windows remain. Load the database before creating.
                    let title = if path == default_path { "Nevernote".to_owned() } else { format!("Nevernote — {}", path.display()) };
                    match View::create(target, proxy.clone(), None, &title) {
                        Ok(main) => {
                            new_note_on_load = Some(main.window.id());
                            views.insert(main.window.id(), main);
                        }
                        Err(e) => { database_alert("Cannot open window", &e, false); }
                    }
                }
                return;
            }
            Event::UserEvent(Message::ImportMarkdown) => {
                if let Some(v) = views.values().find(|v| v.window.is_focused()) {
                    let _ = v.web.evaluate_script("window.openMarkdownImport?.()");
                }
                return;
            }
            Event::UserEvent(Message::MarkdownHover(id, hover)) => {
                if let Some(view) = views.get(&id) {
                    let _ = view
                        .web
                        .evaluate_script(&format!("window.markdownHover?.({hover})"));
                }
                return;
            }
            Event::UserEvent(Message::MarkdownDrop(id, file)) => {
                if let Some(view) = views.get(&id) {
                    let data = {
                        let batch = super::import_images::read_markdown(&file);
                        import_files.insert(id, file);
                        batch
                    };
                    let _ = view
                        .web
                        .evaluate_script(&format!("window.dropMarkdown?.({data})"));
                }
                return;
            }
            Event::UserEvent(Message::Settings) => {
                if let Some(v) = views.values().find(|v| v.window.is_focused()) {
                    let _ = v.web.evaluate_script("window.openSettings?.()");
                }
                return;
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested,
                ..
            } => {
                import_files.remove(&window_id);
                views.remove(&window_id);
                if views.is_empty() {
                    *flow = ControlFlow::Exit;
                }
                return;
            }
            Event::UserEvent(Message::Request(id, mut msg)) => {
                if !views.contains_key(&id) { return; }
                let operation = msg["op"].clone();
                let op = operation.as_str().unwrap_or_default();
                if op == "saveAttachment" {
                    if let Err(e) = save_attachment(&msg) {
                        database_alert("Cannot save attachment", &e.to_string(), false);
                    }
                    return;
                }
                if op == "pickMarkdown" || op == "resolveImages" {
                    let Some(view) = views.get(&id) else { return };
                    let data = if op == "pickMarkdown" {
                        let Some(file) = super::import_images::choose() else {
                            return;
                        };
                        {
                            let batch = super::import_images::read_markdown(&file);
                            import_files.insert(id, file);
                            batch
                        }
                    } else {
                        import_files
                            .remove(&id)
                            .map(|source| {
                                super::import_images::resolve_batch(&source, &msg["paths"])
                            })
                            .unwrap_or(json!({}))
                    };
                    let _ = view.web.evaluate_script(&format!(
                        "window.markdownReply?.({data},{})",
                        op == "resolveImages"
                    ));
                    return;
                }
                if op == "openNote" {
                    let Some(key) = msg["id"].as_str() else {
                        return;
                    };
                    if let Some(view) = views.values().find(|v| v.note.as_deref() == Some(key)) {
                        view.window.set_minimized(false);
                        view.window.set_focus();
                        return;
                    }
                    match View::create(
                        target,
                        proxy.clone(),
                        Some(key.to_owned()),
                        msg["title"].as_str().unwrap_or("Untitled"),
                    ) {
                        Ok(v) => {
                            views.insert(v.window.id(), v);
                        }
                        Err(error) => {
                            if let Some(v) = views.get(&id) {
                                v.receive(&json!({"error":error}));
                            }
                        }
                    }
                    return;
                }
                if op == "formatCode" {
                    let dir = default_path.parent().unwrap().to_owned();
                    let proxy = proxy.clone();
                    std::thread::spawn(move || {
                        let result = super::formatter::format(
                            &dir,
                            msg["lang"].as_str().unwrap_or_default(),
                            msg["source"].as_str().unwrap_or_default(),
                        );
                        let mut reply = json!({"op":"formatCode","request":msg["request"]});
                        match result {
                            Ok(code) => reply["data"] = Value::String(code),
                            Err(error) => reply["error"] = Value::String(error),
                        }
                        let _ = proxy.send_event(Message::Reply(id, reply));
                    });
                    return;
                }
                let result = match op {
                    "preferences" | "setPreferences" => {
                        preferences(&msg, &default_path.with_file_name("settings.json")).map_err(Into::into)
                    }
                    "settings" | "test" | "configure" | "lambda" => {
                        if op == "lambda" { syncing += 1; }
                        let path = if op == "lambda" { path.clone() } else { default_path.clone() };
                        let proxy = proxy.clone();
                        std::thread::spawn(move || {
                            let reply = match super::lambda::handle(&msg, &path) {
                                Ok(data) => json!({"op":msg["op"],"data":data}),
                                Err(error) => json!({"op":msg["op"],"error":error.to_string()}),
                            };
                            let _ = proxy.send_event(Message::Reply(id, reply));
                        });
                        return;
                    }
                    "load" | "sync" | "save" | "search" => store.handle(&msg, &path),
                    _ => return,
                };
                match result {
                    Ok(data) => (
                        id,
                        json!({"op":op,"data":data}),
                        if op == "save" {
                            msg["notes"].take()
                        } else {
                            Value::Null
                        },
                    ),
                    Err(error) => (id, json!({"op":op,"error":error.to_string()}), Value::Null),
                }
            }
            Event::UserEvent(Message::Reply(id, reply)) => {
                if reply["op"] == "lambda" { syncing -= 1; }
                if !views.contains_key(&id) {return;}
                (id, reply, Value::Null)
            },
            _ => return,
        };
        if let Some(view) = views.get(&id) {
            view.receive(&reply);
            if new_note_on_load == Some(id) && reply["op"] == "load" {
                new_note_on_load = None;
                if reply["error"].is_null() {
                    let _ = view.web.evaluate_script("window.createNote?.()");
                }
            }
        }
        if reply["op"] == "setPreferences" && reply["data"].is_object() {
            let updated = json!({"op":"preferences","data":reply["data"]});
            for (other_id, view) in &views {
                if *other_id != id {
                    view.receive(&updated);
                }
            }
            return;
        }
        let updates = match reply["op"].as_str() {
            Some("save") => &changes,
            Some("lambda" | "sync") => &reply["data"],
            _ => return,
        };
        if !updates.is_object() {
            return;
        }
        views.retain(|key, view| {
            if let Some(note) = &view.note {
                let n = &updates[note];
                if n["deleted"] == true {
                    return false;
                }
                if let Some(title) = n["title"].as_str() {
                    view.window
                        .set_title(if title.is_empty() { "Untitled" } else { title });
                }
            }
            if *key != id {
                let _ = view
                    .web
                    .evaluate_script(&format!("window.noteChanges?.({updates})"));
            }
            true
        });
        if views.is_empty() {
            *flow = ControlFlow::Exit;
        }
    })
}

// Leave the target unset so AppKit routes each action to the focused WebKit field.
#[cfg(target_os = "macos")]
fn install_menu(
    proxy: tao::event_loop::EventLoopProxy<Message>,
) -> objc2::rc::Retained<MenuTarget> {
    use objc2::{MainThreadOnly, sel};
    use objc2_app_kit::{NSApplication, NSEventModifierFlags as Flags, NSMenu, NSMenuItem};
    use objc2_foundation::{MainThreadMarker, NSString};
    let mtm = MainThreadMarker::new().unwrap();
    let app = NSApplication::sharedApplication(mtm);
    let bar = NSMenu::new(mtm);
    let submenu = |name: &str| {
        let menu = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str(name));
        let item = NSMenuItem::new(mtm);
        item.setSubmenu(Some(&menu));
        bar.addItem(&item);
        menu
    };
    let app_menu = submenu("Nevernote");
    let file = submenu("File");
    let edit = submenu("Edit");
    let add = |menu: &NSMenu, title: &str, action, key: &str| {
        // SAFETY: callers supply standard single-sender AppKit action selectors.
        unsafe {
            menu.addItemWithTitle_action_keyEquivalent(
                &NSString::from_str(title),
                Some(action),
                &NSString::from_str(key),
            )
        }
    };
    let target = MenuTarget::alloc(mtm).set_ivars(proxy);
    // SAFETY: MenuTarget inherits NSObject's designated initializer.
    let target: objc2::rc::Retained<MenuTarget> = unsafe { objc2::msg_send![super(target), init] };
    let settings = add(&app_menu, "Settings…", sel!(openSettings:), ",");
    // The event loop retains the target for the lifetime of the menu.
    let new_note = add(&file, "New Note", sel!(newNote:), "n");
    file.addItem(&NSMenuItem::separatorItem(mtm));
    let open = add(&file, "Open Database…", sel!(openDatabase:), "o");
    let default_db = add(&file, "Open Default Database", sel!(defaultDatabase:), "");
    let backup = add(&file, "Back Up Database…", sel!(backupDatabase:), "");
    unsafe {
        new_note.setTarget(Some(&target));
        open.setTarget(Some(&target));
        default_db.setTarget(Some(&target));
        backup.setTarget(Some(&target));
    }
    file.addItem(&NSMenuItem::separatorItem(mtm));
    let import = add(&file, "Import Markdown…", sel!(importMarkdown:), "i");
    import.setKeyEquivalentModifierMask(Flags::Command | Flags::Shift);
    unsafe {
        settings.setTarget(Some(&target));
        import.setTarget(Some(&target));
    }
    app_menu.addItem(&NSMenuItem::separatorItem(mtm));
    add(&app_menu, "Hide Nevernote", sel!(hide:), "h");
    add(&app_menu, "Quit Nevernote", sel!(terminate:), "q");
    add(&edit, "Undo", sel!(undo:), "z");
    add(&edit, "Redo", sel!(redo:), "z")
        .setKeyEquivalentModifierMask(Flags::Command | Flags::Shift);
    edit.addItem(&NSMenuItem::separatorItem(mtm));
    add(&edit, "Cut", sel!(cut:), "x");
    add(&edit, "Copy", sel!(copy:), "c");
    add(&edit, "Paste", sel!(paste:), "v");
    add(&edit, "Paste and Match Style", sel!(pasteAsPlainText:), "v")
        .setKeyEquivalentModifierMask(Flags::Command | Flags::Shift | Flags::Option);
    edit.addItem(&NSMenuItem::separatorItem(mtm));
    add(&edit, "Select All", sel!(selectAll:), "a");
    app.setMainMenu(Some(&bar));
    target
}

#[cfg(target_os = "macos")]
objc2::define_class!(
 #[unsafe(super(objc2::runtime::NSObject))]
 #[name="NevernoteMenuTarget"]
 #[thread_kind=objc2::MainThreadOnly]
 #[ivars=tao::event_loop::EventLoopProxy<Message>]
 struct MenuTarget;
 impl MenuTarget{
    #[unsafe(method(newNote:))]
    fn new_note(&self,_sender:&objc2::runtime::AnyObject){
      use objc2::DefinedClass;
      let _=self.ivars().send_event(Message::NewNote);
    }
    #[unsafe(method(backupDatabase:))]
    fn backup_database(&self,_sender:&objc2::runtime::AnyObject){
      use objc2::DefinedClass;
      let _=self.ivars().send_event(Message::Database(DatabaseAction::Backup));
    }
    #[unsafe(method(defaultDatabase:))]
    fn default_database(&self,_sender:&objc2::runtime::AnyObject){
      use objc2::DefinedClass;
      let _=self.ivars().send_event(Message::Database(DatabaseAction::Default));
    }
    #[unsafe(method(openDatabase:))]
    fn open_database(&self,_sender:&objc2::runtime::AnyObject){
      use objc2::DefinedClass;
      let _=self.ivars().send_event(Message::Database(DatabaseAction::Open));
    }
    #[unsafe(method(importMarkdown:))]
    fn import_markdown(&self,_sender:&objc2::runtime::AnyObject){
      use objc2::DefinedClass;
      let _=self.ivars().send_event(Message::ImportMarkdown);
    }
    #[unsafe(method(openSettings:))]
    fn open_settings(&self,_sender:&objc2::runtime::AnyObject){
      use objc2::DefinedClass;
      let _=self.ivars().send_event(Message::Settings);
    }
 }
);

fn preferences(msg: &Value, path: &std::path::Path) -> std::io::Result<Value> {
    if msg["op"] == "preferences" {
        return match std::fs::read(path) {
            Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({})),
            Err(e) => Err(e),
        };
    }
    let prefs = &msg["prefs"];
    super::write(path, &serde_json::to_vec_pretty(prefs)?)?;
    Ok(prefs.clone())
}

#[test]
fn local_preferences_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    let read = json!({"op":"preferences"});
    assert_eq!(preferences(&read, &path).unwrap(), json!({}));
    let prefs = json!({"showDate":false,"editorSize":"20"});
    preferences(&json!({"op":"setPreferences","prefs":prefs}), &path).unwrap();
    assert_eq!(preferences(&read, &path).unwrap(), prefs);
}

#[cfg(target_os = "macos")]
fn set_dock_icon() {
    use objc2::AnyThread;
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::{MainThreadMarker, NSString};
    let app = NSApplication::sharedApplication(MainThreadMarker::new().unwrap());
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Some(contents) = exe.parent().and_then(|dir| dir.parent()) else {
        return;
    };
    let path = contents.join("Resources/Nevernote.icns");
    if let Some(icon) = NSImage::initWithContentsOfFile(
        NSImage::alloc(),
        &NSString::from_str(&path.to_string_lossy()),
    ) {
        // SAFETY: AppKit receives a non-null NSImage on the main event loop.
        unsafe { app.setApplicationIconImage(Some(&icon)) };
    }
}

#[derive(Clone, Copy)]
enum DatabaseAction {
    Open,
    Default,
    Backup,
}

fn backup_filename(date: &objc2_foundation::NSDate, zone: &objc2_foundation::NSTimeZone) -> String {
    use objc2_foundation::{NSDateFormatter, NSLocale, NSString};
    let formatter = NSDateFormatter::new();
    formatter.setLocale(Some(&NSLocale::localeWithLocaleIdentifier(
        &NSString::from_str("en_US_POSIX"),
    )));
    formatter.setTimeZone(Some(zone));
    formatter.setDateFormat(Some(&NSString::from_str("yyyy-MM-dd")));
    format!("Nevernote-{}.db", formatter.stringFromDate(date))
}

#[test]
fn backup_filename_uses_local_calendar_date() {
    use objc2_foundation::{NSDate, NSTimeZone};
    let midnight = NSDate::dateWithTimeIntervalSince1970(0.0);
    for (offset, expected) in [
        (-3600, "Nevernote-1969-12-31.db"),
        (3600, "Nevernote-1970-01-01.db"),
    ] {
        assert_eq!(
            backup_filename(&midnight, &NSTimeZone::timeZoneForSecondsFromGMT(offset)),
            expected
        );
    }
}

#[allow(deprecated)]
fn database_path(action: DatabaseAction, default: &std::path::Path) -> Option<PathBuf> {
    use objc2_app_kit::{NSModalResponseOK, NSOpenPanel, NSSavePanel};
    use objc2_foundation::{MainThreadMarker, NSArray, NSString};
    let mtm = MainThreadMarker::new()?;
    let types = NSArray::from_retained_slice(&["db", "sqlite", "sqlite3"].map(NSString::from_str));
    let url = match action {
        DatabaseAction::Default => return Some(default.to_owned()),
        DatabaseAction::Open => {
            let panel = NSOpenPanel::openPanel(mtm);
            panel.setMessage(Some(&NSString::from_str(
                "Open a trusted Nevernote database for editing.",
            )));
            panel.setAllowedFileTypes(Some(&types));
            if panel.runModal() != NSModalResponseOK {
                return None;
            }
            panel.URL()?
        }
        DatabaseAction::Backup => {
            let panel = NSSavePanel::savePanel(mtm);
            use objc2_foundation::{NSDate, NSTimeZone};
            let name = backup_filename(&NSDate::date(), &NSTimeZone::localTimeZone());
            panel.setNameFieldStringValue(&NSString::from_str(&name));
            panel.setAllowedFileTypes(Some(&types));
            panel.setMessage(Some(&NSString::from_str(
                "Save an unencrypted copy of all notes and attachments. Choose a new file name.",
            )));
            if panel.runModal() != NSModalResponseOK {
                return None;
            }
            panel.URL()?
        }
    };
    Some(PathBuf::from(url.path()?.to_string()))
}

fn database_alert(title: &str, detail: &str, confirm: bool) -> bool {
    use objc2_foundation::{MainThreadMarker, NSString};
    let alert = objc2_app_kit::NSAlert::new(MainThreadMarker::new().unwrap());
    alert.setMessageText(&NSString::from_str(title));
    alert.setInformativeText(&NSString::from_str(detail));
    if confirm {
        alert.addButtonWithTitle(&NSString::from_str("Switch Database"));
        alert.addButtonWithTitle(&NSString::from_str("Cancel"));
    }
    alert.runModal() == 1000
}

fn save_attachment(msg: &Value) -> Result<(), Box<dyn std::error::Error>> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use objc2_app_kit::{NSModalResponseOK, NSSavePanel};
    use objc2_foundation::{MainThreadMarker, NSString};
    use std::io::Write;
    let name = msg["name"]
        .as_str()
        .filter(|n| !n.is_empty() && !n.contains(['/', ':', '\\']) && !n.starts_with('.'))
        .ok_or("Invalid attachment name")?;
    let bytes = STANDARD.decode(
        msg["data"]
            .as_str()
            .and_then(|s| s.strip_prefix("data:application/octet-stream;base64,"))
            .ok_or("Invalid attachment")?,
    )?;
    let panel = NSSavePanel::savePanel(MainThreadMarker::new().unwrap());
    panel.setNameFieldStringValue(&NSString::from_str(name));
    panel.setMessage(Some(&NSString::from_str("Save attachment to a new file")));
    if panel.runModal() != NSModalResponseOK {
        return Ok(());
    }
    let path = PathBuf::from(
        panel
            .URL()
            .and_then(|url| url.path())
            .ok_or("Invalid destination")?
            .to_string(),
    );
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or("Invalid folder")?)?;
    tmp.write_all(&bytes)?;
    tmp.persist_noclobber(path)?;
    Ok(())
}
