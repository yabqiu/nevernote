use crate::titlebar::Palette;
use crate::workspaces::Catalog;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::PathBuf,
    time::{Duration, Instant},
};
use tao::{
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget},
    window::{Window, WindowBuilder, WindowId},
};

#[cfg(target_os = "macos")]
#[path = "editor_menu.rs"]
mod editor_menu;
#[cfg(target_os = "macos")]
#[path = "input_source.rs"]
mod input_source;

struct PendingInstall {
    source: WindowId,
    installer: crate::updates::Installer,
    waiting: std::collections::HashSet<WindowId>,
}

enum Message {
    UpdatePrepared(WindowId, Result<crate::updates::Installer, String>),
    UpdateTimeout(u64),
    #[cfg(target_os = "macos")]
    EditorCommand(usize),
    AutoSync,
    BackupDone(PathBuf, Result<(), String>),
    SyncProgress(Value),
    SyncLog(Value),
    S3Done(bool, Value, Result<crate::s3::Outcome, String>),
    Database(DatabaseAction),
    Request(WindowId, Value),
    Reply(WindowId, Value),
    Settings,
    About,
    Backup,
    NewNote,
    ImportMarkdown,
    ExportMarkdown,
    PdfReady(WindowId, PathBuf, Result<bool, String>),
    AttachmentDrop(WindowId, Vec<PathBuf>, (i32, i32)),
    MarkdownDrop(WindowId, Vec<PathBuf>),
    MarkdownHover(WindowId, bool),
}
struct View {
    #[cfg(target_os = "macos")]
    menu_state: Value,
    #[cfg(target_os = "macos")]
    picker_input: Option<input_source::PickerInput>,
    export: Option<tempfile::TempDir>,
    export_folder: Option<PathBuf>,
    web: wry::WebView,
    window: Window,
    note: Option<String>,
}
impl View {
    fn reveal(&self) {
        if !self.window.is_visible() {
            self.window.set_visible(true);
        }
        self.window.set_minimized(false);
        self.window.set_focus();
    }

    fn create(
        palette: Palette,
        memory: &crate::window_memory::WindowMemory,
        events: &EventLoopWindowTarget<Message>,
        proxy: EventLoopProxy<Message>,
        note: Option<String>,
        title: &str,
    ) -> Result<Self, String> {
        let builder =
            WindowBuilder::new()
                .with_title(title)
                .with_inner_size(tao::dpi::LogicalSize::new(
                    if note.is_some() { 840 } else { 1120 },
                    760,
                ));
        let (builder, position) = memory.restore(events, note.as_deref(), builder);
        let window = palette.configure(builder).build(events).map_err(|e| e.to_string())?;
        #[cfg(windows)]
        palette.apply(&window);
        #[cfg(target_os = "macos")]
        let restored = crate::window_memory::restore_native(&window, note.as_deref());
        #[cfg(not(target_os = "macos"))]
        let restored = false;
        // On macOS the builder positions the content rect, not the title bar.
        if let Some(position) = position.filter(|_| !restored) {
            window.set_outer_position(position);
        }
        if !restored && memory.maximized(note.as_deref()) {
            window.set_maximized(true);
        }
        let id = window.id();
        let drag_proxy = proxy.clone();
        let dragging = std::cell::Cell::new(false);
        #[cfg(windows)]
        let mut context = wry::WebContext::new(Some(
            std::env::home_dir()
                .ok_or("Missing user home")?
                .join(".nevernote/webview"),
        ));
        // NavigateToString cannot load our multi-megabyte offline editor in WebView2.
        #[cfg(windows)]
        let builder = wry::WebViewBuilder::new_with_web_context(&mut context)
            .with_custom_protocol("nevernote".into(), |_, _| {
                let html =
                    include_str!("index.html").replace("/*bundle*/", include_str!("bundle.js"));
                wry::http::Response::builder()
                    .header("Content-Type", "text/html; charset=utf-8")
                    .header("Cache-Control", "no-store")
                    .body(std::borrow::Cow::Owned(html.into_bytes()))
                    .unwrap()
            })
            .with_url("nevernote://localhost/")
            .with_navigation_handler(|url| {
                matches!(
                    url.as_str(),
                    "http://nevernote.localhost/" | "nevernote://localhost/" | "about:blank"
                )
            })
            .with_initialization_script("window.nevernoteWindows = true;");
        #[cfg(not(windows))]
        let builder = wry::WebViewBuilder::new()
            .with_navigation_handler(|url| url == "about:blank")
            .with_html(include_str!("index.html").replace("/*bundle*/", include_str!("bundle.js")));
        let web = builder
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
                let attachments = |paths: &[PathBuf]| {
                    !paths.is_empty() && paths.iter().all(|path| {
                        path.extension().and_then(|s| s.to_str()).is_some_and(|s|
                            matches!(s.to_ascii_lowercase().as_str(), "pdf" | "txt" | "png" | "jpg" | "jpeg" | "gif" | "webp"))
                    })
                };
                match event {
                    DragDropEvent::Enter { paths, .. } if attachments(&paths) => {
                        dragging.set(true);
                        true
                    }
                    DragDropEvent::Drop { paths, position } if attachments(&paths) => {
                        dragging.set(false);
                        let _ = drag_proxy.send_event(Message::AttachmentDrop(id, paths, position));
                        true
                    }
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
            .with_initialization_script(format!(
                "window.nativeEditorMenu = true; window.standaloneNote = {}; window.standaloneTitle = {}; window.appVersion = {}; window.buildTime = {};",
                json!(note), json!(title), json!(env!("CARGO_PKG_VERSION")), json!(build_time())
            ))
            .with_ipc_handler(move |req| {
                if let Ok(msg) = serde_json::from_str(req.body()) {
                    let _ = proxy.send_event(Message::Request(id, msg));
                }
            })
            .build(&window)
            .map_err(|e| e.to_string())?;
        Ok(Self {
            web,
            window,
            note,
            #[cfg(target_os = "macos")]
            menu_state: Value::Null,
            #[cfg(target_os = "macos")]
            picker_input: None,
            export: None,
            export_folder: None,
        })
    }
    // Apply both local saves and remote changes to the standalone window.
    fn update_note_window(&self, updates: &Value) -> bool {
        let Some(key) = &self.note else { return true };
        let note = &updates[key];
        if note["deleted"] == true {
            return false;
        }
        if let Some(title) = note["title"].as_str() {
            self.window.set_title(if title.is_empty() { "Untitled" } else { title });
        }
        true
    }

    fn receive(&self, reply: &Value) {
        let _ = self.web.evaluate_script(&format!("receive({reply})"));
    }
}

// Windows uses a WebView menu. Use note IDs, not titles, to distinguish duplicates.
fn refresh_window_list(views: &HashMap<WindowId, View>) {
    if !cfg!(windows) {
        return;
    }
    let mut entries: Vec<_> = views.values()
        .map(|v| (v.note.as_deref(), v.window.title()))
        .collect();
    entries.sort_by_key(|(id, title)| (id.is_some(), title.to_lowercase(), *id));
    let script = format!("window.setWindowList?.({})", json!(entries));
    for view in views.values() {
        let _ = view.web.evaluate_script(&script);
    }
}

// Only schedule a location already confirmed by a successful manual sync.
// Never upload to an incomplete draft or read a password from the UI.
fn auto_plan(settings: &Value, last: &Value) -> Option<(Duration, Value)> {
    let minutes = settings["interval"].as_str()?.parse::<u64>().ok()?;
    if !(1..=1440).contains(&minutes)
        || !matches!(settings["auth"].as_str(), Some("vault" | "profile"))
    {
        return None;
    }
    let cfg = crate::s3::config(settings).ok()?;
    if ["provider", "accountId", "bucket", "folder", "auth", "profile"]
        .iter()
        .any(|k| cfg[*k] != last[*k])
    {
        return None;
    }
    let mut request = settings.clone();
    request["op"] = json!("s3Sync");
    Some((Duration::from_secs(minutes * 60), request))
}

pub fn run(default_path: PathBuf) {
    let catalog = Catalog::read(&default_path).ok();
    let mut path = catalog
        .as_ref()
        .and_then(Catalog::last)
        .unwrap_or_else(|| default_path.clone());
    let title = catalog
        .as_ref()
        .map(|c| c.title(&path))
        .unwrap_or_else(|| "Nevernote".into());
    let mut syncing = 0usize;
    let mut downloading = false;
    let mut pending: Option<PendingInstall> = None;
    let mut generation = 0u64;
    let mut reschedule = false;
    let mut backup_tick: Option<Instant> = None;
    let mut backup_busy = false;
    let mut backup_error: Option<String> = None;
    let mut timer: Option<(Instant, Duration, Value)> = None;
    let mut progress: Option<Value> = None;
    let mut new_note_on_load = None;
    let mut tag_on_load = None;
    let mut overview = (std::collections::HashSet::<String>::new(), None::<i64>);
    let schedule = |due: Option<Instant>| {
        let next = due.map(|d| {
            (std::time::UNIX_EPOCH.elapsed().unwrap_or_default()
                + d.saturating_duration_since(Instant::now()))
            .as_millis() as u64
        });
        json!({"op":"s3Schedule","data":{"active":due.is_some(),"nextAt":next}})
    };
    let status = |pending: usize, last: Option<i64>| json!({"op":"s3Status","data":{"pending":pending,"lastSync":last}});
    let mut memory =
        crate::window_memory::WindowMemory::new(default_path.with_file_name("windows.json"));
    let events = EventLoopBuilder::<Message>::with_user_event().build();
    let proxy = events.create_proxy();
    #[cfg(target_os = "macos")]
    let editor_menu = install_menu(proxy.clone());
    let settings_path = default_path.with_file_name("settings.json");
    let settings = preferences(&json!({"op":"preferences"}), &settings_path).unwrap_or_default();
    let mut palette = Palette::from_settings(&settings);
    let main = View::create(palette, &memory, &events, proxy.clone(), None, &title).unwrap();
    let mut views = HashMap::from([(main.window.id(), main)]);
    let mut attachment_files = HashMap::new();
    let mut import_files = HashMap::new();
    let mut store = super::storage::Store::default();
    events.run(move |event, target, flow| {
        if reschedule {
            reschedule=false;
            timer=store.1.as_ref().and_then(|vault|{
                let last=&vault.ring["s3"];
                let settings=Catalog::read(&default_path).ok()?.state(&path,last);
                let (interval,msg)=auto_plan(&settings["config"],last)?;
                Some((Instant::now()+interval,interval,msg))
            });
            for view in views.values(){
                view.receive(&schedule(timer.as_ref().map(|t| t.0)));
            }
        }
        *flow = if let Some((due,interval,_))=timer.as_mut(){
            if Instant::now()>=*due{
                *due=Instant::now()+*interval;
                if syncing==0{let _=proxy.send_event(Message::AutoSync);}
            }
            ControlFlow::WaitUntil(*due)
        }else{ControlFlow::Wait};
        if let Some(due)=backup_tick {
            if Instant::now()>=due {
                backup_tick=Some(Instant::now()+Duration::from_secs(60));
                if !backup_busy && syncing==0 {
                    if let Some(id)=views.keys().next(){
                        let _=proxy.send_event(Message::Request(*id,json!({"op":"backupTick"})));
                    }
                }
            }
            let next=backup_tick.unwrap();
            if !matches!(*flow, ControlFlow::WaitUntil(other) if other < next) {
                *flow=ControlFlow::WaitUntil(next);
            }
        }
        if let Event::WindowEvent {window_id, event, ..} = &event {
            if let WindowEvent::ThemeChanged(theme) = event {
                if let Some(view) = views.get(window_id) {
                    palette.system_changed(&view.window, *theme);
                }
            }
            #[cfg(target_os = "macos")]
            if matches!(event, WindowEvent::Focused(false) | WindowEvent::CloseRequested) {
                if let Some(view) = views.get_mut(window_id) {
                    view.picker_input = None;
                }
            }
            #[cfg(target_os = "macos")]
            if matches!(event, WindowEvent::Focused(true)) {
                if let Some(view) = views.get(window_id) {
                    editor_menu.update(&view.menu_state);
                }
            }
            if matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::CloseRequested | WindowEvent::Focused(false)) {
                if let Some(v) = views.get(window_id) {
                    memory.capture(v.note.as_deref(), &v.window);
                }
                if matches!(event, WindowEvent::CloseRequested | WindowEvent::Focused(false)) {memory.flush();}
            }
        }
        if let Some(due) = memory.deadline {
            if Instant::now() >= due {
                memory.flush();
            } else if let ControlFlow::WaitUntil(other) = *flow {
                *flow = ControlFlow::WaitUntil(due.min(other));
            } else {
                *flow = ControlFlow::WaitUntil(due);
            }
        }
        if matches!(event, Event::LoopDestroyed) {
            for v in views.values() {
                memory.capture(v.note.as_deref(), &v.window);
            }
            memory.flush();
            return;
        }
        let event=match event{
            Event::UserEvent(Message::AutoSync)=>{
                let Some((_,_,msg))=&timer else{return};
                let Some(id)=views.keys().next() else{return};
                if syncing!=0||store.1.is_none(){return}
                Event::UserEvent(Message::Request(*id,msg.clone()))
            }
            other=>other
        };
        // Freeze each WebView only after the verified replacement is ready.
        // Never restart if a window is busy, unresponsive or has unsaved edits.
        let failure = match &event {
            Event::UserEvent(Message::UpdateTimeout(n)) if *n == generation && pending.is_some() =>
                Some("A window did not respond. Try again.".to_owned()),
            Event::UserEvent(Message::Request(id, msg)) if msg["op"] == "updateReady" => {
                let Some(job) = pending.as_mut() else { return };
                if msg["generation"] != generation || !job.waiting.remove(id) { return; }
                if msg["ready"] != true || syncing > 0 || backup_busy || !views.contains_key(&job.source)
                    || job.waiting.iter().any(|key| !views.contains_key(key)) {
                    Some("Finish saving, close other dialogs and wait for sync or backup to finish before updating.".to_owned())
                } else if job.waiting.is_empty() {
                    let job = pending.take().unwrap();
                    match job.installer.start() {
                        Ok(()) => { *flow = ControlFlow::Exit; return; }
                        Err(e) => Some(e.to_string()),
                    }
                } else { return; }
            }
            _ => None,
        };
        if let Some(error) = failure {
            pending = None;
            for view in views.values() {
                view.receive(&json!({"op":"updateAborted","error":error}));
            }
            return;
        }
        let mut reverted = false;
        let (id, reply, changes) = match event {
            #[cfg(target_os = "macos")]
            Event::NewEvents(tao::event::StartCause::Init) => return set_dock_icon(),
            Event::UserEvent(Message::UpdatePrepared(id, result)) => {
                downloading = false;
                let Some(source) = views.get(&id) else { return };
                let installer = match result {
                    Ok(installer) => installer,
                    Err(error) => {
                        source.receive(&json!({"op":"updateResult","error":error}));
                        return;
                    }
                };
                generation += 1;
                pending = Some(PendingInstall { source:id, installer, waiting:views.keys().copied().collect() });
                for view in views.values() {
                    view.receive(&json!({"op":"prepareRestart","generation":generation}));
                }
                let proxy = proxy.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(8));
                    let _ = proxy.send_event(Message::UpdateTimeout(generation));
                });
                return;
            }
            Event::UserEvent(Message::Database(action)) => {
                if pending.is_some() { return; }
                let Some(file) = database_path(action, &default_path) else { return };
                if syncing > 0 {
                    database_alert("Sync in progress", "Try again when sync finishes.", false);
                    return;
                }
                if file.canonicalize().is_ok_and(|p| Some(p) == path.canonicalize().ok()) {
                    database_alert("Database already open", &file.display().to_string(), false);
                    return;
                }
                let opened = (|| -> crate::vault::Result<_> {
                    let file = crate::vault::unpack(&file)?;
                    let next = if crate::vault::encrypted(&file)? {
                        if !crate::vault::ring_file(&file).is_file() {
                            return Err("Missing matching .nnkeys file".into());
                        }
                        super::storage::Store::default()
                    } else {
                        super::storage::Store::open_existing(&file)?
                    };
                    Ok((file, next))
                })();
                let (file, next) = match opened {
                    Ok(db) => db,
                    Err(e) => {
                        database_alert("Cannot open database", &e.to_string(), false);
                        return;
                    }
                };
                if !database_alert("Switch databases?", &format!("{}\n\nCurrent note windows will close. Finish any open dialogs first. Edits will be saved directly to this file. External files must be reopened manually after restarting.",file.display()), true) {return;}
                let title = Catalog::read(&default_path).map(|catalog|catalog.title(&file)).unwrap_or_else(|_|"Nevernote".to_owned());
                match View::create(palette, &memory, target,proxy.clone(),None,&title) {
                    Ok(main) => {
                        views = HashMap::from([(main.window.id(),main)]);
                        import_files.clear();
                        if let Ok(mut catalog)=Catalog::read(&default_path){
                            if let Err(e)=catalog.activate(&file){database_alert("Cannot remember database",&e.to_string(),false);}
                        }
                        timer=None;
                        backup_tick=None;
                        backup_error=None;
                        path = file;
                        store = next;
                    }
                    Err(e) => {database_alert("Cannot open window",&e,false);}
                }
                return;
            }
            #[cfg(target_os = "macos")]
            Event::Reopen { .. } => {
                if let Some(main) = views.values().find(|v| v.note.is_none()) {
                    main.reveal();
                }
                return;
            }
            Event::UserEvent(Message::NewNote) => {
                if let Some(main) = views.values().find(|v| v.note.is_none()) {
                    main.reveal();
                    let _ = main.web.evaluate_script("window.createNote?.()");
                } else {
                    // Only standalone note windows remain. Load the database before creating.
                    let title = if path == default_path { "Nevernote".to_owned() } else { format!("Nevernote — {}", path.display()) };
                    match View::create(palette, &memory, target, proxy.clone(), None, &title) {
                        Ok(main) => {
                            new_note_on_load = Some(main.window.id());
                            views.insert(main.window.id(), main);
                        }
                        Err(e) => { database_alert("Cannot open window", &e, false); }
                    }
                }
                return;
            }
            #[cfg(target_os = "macos")]
            Event::UserEvent(Message::EditorCommand(tag)) => {
                if let Some(view) = views.values().find(|v| v.window.is_focused()) {
                    if let Some(command) = editor_menu.command(tag) {
                        let _ = view.web.evaluate_script(&format!("window.editorCommand?.({})", json!(command)));
                    }
                }
                return;
            }
            Event::UserEvent(Message::ExportMarkdown) => {
                if let Some(v) = views.values().find(|v| v.window.is_focused())
                    .or_else(|| views.values().find(|v| v.note.is_none())) {
                    v.reveal();
                    let _ = v.web.evaluate_script("window.openMarkdownExport?.()");
                }
                return;
            }
            Event::UserEvent(Message::ImportMarkdown) => {
                if let Some(v) = views.values().find(|v| v.window.is_focused())
                    .or_else(|| views.values().find(|v| v.note.is_none())) {
                    v.reveal();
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
            Event::UserEvent(Message::AttachmentDrop(id, paths, (x, y))) => {
                if let Some(view) = views.get(&id) {
                    attachment_files.insert(id, paths);
                    let physical = cfg!(windows);
                    let _ = view.web.evaluate_script(&format!(
                        "window.attachmentDrop?.({x},{y},{physical})"
                    ));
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
            Event::UserEvent(action @ (Message::Settings | Message::About | Message::Backup)) => {
                if let Some(v) = views.values().find(|v| v.window.is_focused())
                    .or_else(|| views.values().find(|v| v.note.is_none())) {
                    v.reveal();
                    let _ = v.web.evaluate_script(match action {
                        Message::About => "window.openAbout?.()",
                        Message::Backup => "window.openBackup?.()",
                        _ => "window.openSettings?.()",
                    });
                }
                return;
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested,
                ..
            } => {
                // Keep the main WebView, pending edits and sync timer alive between Dock clicks.
                #[cfg(target_os = "macos")]
                if let Some(main) = views.get(&window_id).filter(|v| v.note.is_none()) {
                    main.window.set_visible(false);
                    return;
                }
                attachment_files.remove(&window_id);
                import_files.remove(&window_id);
                views.remove(&window_id);
                refresh_window_list(&views);
                if views.is_empty() {
                    *flow = ControlFlow::Exit;
                }
                return;
            }
            Event::UserEvent(Message::BackupDone(source,result))=>{
                backup_busy=false;
                if source==path {backup_error=result.err();}
                if backup_tick.is_some() {
                    if let Some(id)=views.keys().next(){
                        let _=proxy.send_event(Message::Request(*id,json!({"op":"backupStatus"})));
                    }
                }
                return;
            }
            Event::UserEvent(Message::SyncLog(entry)) => {
                if let Some(main) = views.values().find(|v| v.note.is_none()) {
                    main.receive(&entry);
                }
                return;
            }
            Event::UserEvent(Message::SyncProgress(update))=>{
                for view in views.values(){view.receive(&update)}
                progress=Some(update);
                return;
            }
            Event::UserEvent(Message::S3Done(separate, cfg, result)) => {
                reschedule=true;
                progress=None;
                syncing -= 1;
                let reply = match result.and_then(|out| {
                    let deletions = out.deletions;
                    let downloaded = out.changes.as_object().unwrap().len() - out.conflicts - deletions.received;
                    if separate {
                        let restore = || -> crate::vault::Result<_> {
                            let (file, next) = store.restore_separately(&default_path, cfg, out)?;
                            let mut catalog = Catalog::read(&default_path)?;
                            let main = View::create(palette, &memory, target, proxy.clone(), None, &catalog.title(&file))?;
                            catalog.activate(&file)?;
                            Ok((file,next,main))
                        };
                        let (file,next,main) = restore().map_err(|e| e.to_string())?;
                        views = HashMap::from([(main.window.id(),main)]);
                        import_files.clear();
                        store = next;
                        backup_tick=None;
                        backup_error=None;
                        path = file;
                        timer = None;
                        return Ok((0,downloaded,0,deletions,json!({})));
                    }
                    let uploaded = out.uploaded;
                    let conflicts=out.conflicts;

                    store
                        .finish_sync(&path, cfg, out)
                        .map(|updates| (uploaded, downloaded, conflicts, deletions, updates))
                        .map_err(|e| e.to_string())
                }) {
                    Ok((uploaded, downloaded, conflicts, deletions, updates)) => {
                        let count = updates.as_object().unwrap().len();
                        if count > 0 {
                            let script = format!("window.noteChanges?.({updates})");
                            views.retain(|_, view| {
                                if !view.update_note_window(&updates) {
                                    return false;
                                }
                                let _ = view.web.evaluate_script(&script);
                                true
                            });
                            refresh_window_list(&views);
                        }
                        json!({"op":"s3Done","security":store.status(),"data":{"uploaded":uploaded,"downloaded":downloaded,"conflicts":conflicts,"deletionsSent":deletions.sent,"deletionsReceived":deletions.received}})
                    }
                    Err(error) => json!({"op":"s3Done","security":store.status(),"error":error}),
                };
                if reply["error"].is_null() {
                    overview = store.sync_overview().unwrap_or_default();
                }
                for view in views.values() {
                    view.receive(&reply);
                    view.receive(&status(overview.0.len(),overview.1));
                }
                return;
            }
            Event::UserEvent(Message::PdfReady(id,dir,result)) => {
                let Some(view)=views.get_mut(&id) else {return};
                // Ignore a cancelled batch even if another export has already started.
                if view.export.as_ref().map(|d|d.path())!=Some(dir.as_path()) {return}
                match result.and_then(|last| crate::export::finish(&mut view.export,last).map_err(|e|e.to_string())) {
                    Ok(data)=>view.receive(&json!({"op":"exportResult","data":data})),
                    Err(error)=>{
                        view.export=None;
                        view.receive(&json!({"op":"exportResult","error":error}))
                    }
                }
                return;
            }
            Event::UserEvent(Message::Request(id, mut msg)) => {
                if !views.contains_key(&id) { return; }
                let operation = msg["op"].clone();
                let op = operation.as_str().unwrap_or_default();

                #[cfg(target_os = "macos")]
                if op == "languagePicker" {
                    let view = views.get_mut(&id).unwrap();
                    if msg["open"] != true {
                        view.picker_input = None;
                    } else if view.window.is_focused() && view.picker_input.is_none() {
                        view.picker_input = input_source::PickerInput::begin();
                    }
                    return;
                }
                #[cfg(target_os = "macos")]
                if op == "editorMenuState" {
                    let view = views.get_mut(&id).unwrap();
                    view.menu_state = msg["state"].take();
                    if view.window.is_focused() { editor_menu.update(&view.menu_state); }
                    return;
                }
                if op == "toggleFullscreen" {
                    let window = &views[&id].window;
                    let full = window.fullscreen().is_none();
                    window.set_fullscreen(full.then_some(tao::window::Fullscreen::Borderless(None)));
                    return;
                }
                if op == "openWebLink" {
                    if let Some(url) = msg["url"].as_str().filter(|s|
                        (s.starts_with("https://") || s.starts_with("http://"))
                        && !s.chars().any(|c| c.is_control() || c == '"')) {
                        #[cfg(target_os = "macos")]
                        let _ = std::process::Command::new("/usr/bin/open").arg(url).spawn();
                        #[cfg(windows)]
                        if let Some(root) = std::env::var_os("SystemRoot") {
                            let _ = std::process::Command::new(PathBuf::from(root).join("explorer.exe"))
                                .arg(url).spawn();
                        }
                    }
                    return;
                }
                if op == "downloadImage" {
                    let proxy = proxy.clone();
                    let url = msg["url"].as_str().unwrap_or_default().to_owned();
                    let request = msg["request"].clone();
                    std::thread::spawn(move || {
                        let reply = match crate::import_images::download(&url) {
                            Ok(data) => json!({"op":"imageResult","request":request,"data":data}),
                            Err(error) => json!({"op":"imageResult","request":request,"error":error}),
                        };
                        let _ = proxy.send_event(Message::Reply(id, reply));
                    });
                    return;
                }
                if op == "checkUpdate" {
                    let proxy = proxy.clone();
                    std::thread::spawn(move || {
                        let reply = match crate::updates::check() {
                            Ok(data) => json!({"op":"updateResult","data":data}),
                            Err(e) => json!({"op":"updateResult","error":e.to_string()}),
                        };
                        let _ = proxy.send_event(Message::Reply(id, reply));
                    });
                    return;
                }
                if op == "downloadUpdate" {
                    if downloading || pending.is_some() || syncing > 0 || backup_busy {
                        views[&id].receive(&json!({"op":"updateResult","error":"Wait for the current update, sync or backup to finish and try again."}));
                        return;
                    }
                    downloading = true;
                    let proxy = proxy.clone();
                    std::thread::spawn(move || {
                        let installer = crate::updates::prepare(&msg).map_err(|e| e.to_string());
                        let _ = proxy.send_event(Message::UpdatePrepared(id, installer));
                    });
                    return;
                }

                if op.starts_with("backup") {
                    let result=(||->crate::vault::Result<Option<Value>>{
                        store.check_unlocked(&path)?;
                        let mut plan=crate::backup::Backups::load(&default_path,&path)?;
                        if backup_busy && op!="backupStatus" {return Ok(None)}
                        if matches!(op,"backupNow"|"backupTick") {
                            let force=op=="backupNow";
                            let now=chrono::Local::now().timestamp_millis();
                            if !force && !plan.due(now){return Ok(None)}
                            let status=plan.status();
                            let source=path.clone();
                            let vault=store.1.clone();
                            let proxy=proxy.clone();
                            backup_busy=true;
                            backup_error=None;
                            std::thread::spawn(move || {
                                let result=crate::storage::Store::backup_reader(&source,vault)
                                    .and_then(|db|plan.run(&db,now))
                                    .map_err(|e|e.to_string());
                                let _=proxy.send_event(Message::BackupDone(source,result));
                            });
                            return Ok(Some(status));
                        } else if op!="backupStatus" {
                            plan.configure(&msg)?;
                            backup_error=None;
                            if matches!(op,"backupSettings"|"backupChoose"|"backupDefault"|"backupReset") {
                                backup_tick=Some(Instant::now()+Duration::from_secs(5));
                            }
                        }
                        Ok(Some(plan.status()))
                    })();
                    let data=match result {
                        Ok(None)=>return,
                        Ok(Some(data))=>data,
                        Err(e)=>{backup_error=Some(e.to_string());Value::Null}
                    };
                    let reply=json!({"op":"backupStatus","data":data,"busy":backup_busy,"error":backup_error});
                    for view in views.values(){view.receive(&reply)}
                    return;
                }
                if matches!(op,"exportFolder"|"exportClose"|"exportBegin"|"exportNote"|"exportCancel"|"exportSource") {
                    let view = views.get_mut(&id).unwrap();
                    if op == "exportClose" {
                        view.export = None;
                        view.export_folder = None;
                        return;
                    }
                    if op == "exportFolder" {
                        if view.export.is_some() {return;}
                        if let Some(dir) = crate::export::folder("Choose the folder where unencrypted files will be saved.") {view.export_folder = Some(dir);}
                        let path = view.export_folder.as_ref().map(|dir|dir.display().to_string());
                        view.receive(&json!({"op":"exportResult","data":{"folder":path}}));
                        return;
                    }
                    if op == "exportCancel" { view.export = None; return; }
                    let unlocked=store.check_unlocked(&path);
                    if unlocked.is_ok() && op=="exportNote" && msg["file"].as_str().is_some_and(|n|n.ends_with(".pdf")) {
                        if let Some(session)=&view.export {
                            let dir=session.path().to_owned();
                            let proxy=proxy.clone();
                            std::thread::spawn(move || {
                                let result=crate::export::write_note(&dir,&msg).map(|_|msg["last"]==true).map_err(|e|e.to_string());
                                let _=proxy.send_event(Message::PdfReady(id,dir,result));
                            });
                            return;
                        }
                    }
                    let result = unlocked.and_then(|_| {
                        if op == "exportSource" && (view.export.is_some() || msg["clipboard"] == true) {
                            let key = msg["id"].as_str().ok_or("Missing note ID")?;
                            let mut data = store.handle(&json!({"op":"loadOne","id":key}), &path)?;
                            if data[key].is_null() || data[key]["deleted"] == true {
                                return Err("Note unavailable".into());
                            }
                            let mut result = json!({});
                            result["source"] = data[key].take();
                            return Ok(result);
                        }
                        crate::export::handle(&mut view.export,view.export_folder.as_deref(),&msg)
                    });
                    match result {
                        Ok(data) => view.receive(&json!({"op":"exportResult","data":data})),
                        Err(e) => {
                            view.export=None;
                            view.receive(&json!({"op":"exportResult","error":e.to_string()}))
                        }
                    }
                    return;
                }
                if op.starts_with("s3") {
                    let prepare = (|| -> crate::vault::Result<bool> {
                        let mut catalog = Catalog::read(&default_path)?;
                        if op == "s3Refresh" {
                            views[&id].receive(&schedule(timer.as_ref().map(|t| t.0)));
                            views[&id].receive(
                                &json!({"op":"s3State","data":catalog.state(&path,&store.status()["config"])}),
                            );
                            return Ok(true);
                        }
                        if op == "s3Draft" {
                            // Preserve a legacy or restored destination before its first switch.
                            let old = catalog.state(&path, &store.status()["config"]);
                            let current = &old["config"];
                            if current["s3Path"].is_string() && (current["provider"] == "r2") != (msg["provider"] == "r2") {
                                catalog.draft(&path, current)?;
                            }
                            catalog.draft(&path, &msg)?;
                            reschedule=true;
                            return Ok(true);
                        }
                        Ok(false)
                    })();
                    match prepare {
                        Ok(true) => return,
                        Err(e) => {
                            views[&id].receive(&json!({"op":match op{"s3Restore"|"s3Sync"=>"s3Done","s3Refresh"=>"s3State",_=>op},"error":e.to_string()}));
                            return;
                        }
                        _ => {}
                    }
                }
                if op == "load" {
                    refresh_window_list(&views);
                    if views[&id].note.is_none(){reschedule=true}
                    if let Some(update)=&progress{views[&id].receive(update)}
                    let unlock = store.check_unlocked(&path);
                    match Catalog::read(&default_path) {
                        Ok(catalog) => views[&id].receive(
                            &json!({"op":"s3State","data":catalog.state(&path,&store.status()["config"])}),
                        ),
                        Err(e) => views[&id].receive(&json!({"op":"s3State","error":e.to_string()})),
                    }
                    if let Err(e) = unlock {
                        views[&id].receive(&json!({"op":"vaultLocked","error":e.to_string()}));
                        return;
                    }
                    views[&id].receive(&json!({"op":"vaultStatus","security":store.status()}));
                    let view = &views[&id];
                    if let Some(key) = view.note.as_deref() {
                        // The main window already maintains the library-wide sync overview.
                        let mut reply = json!({"op":"load"});
                        match store.handle(&json!({"op":"loadOne","id":key}), &path) {
                            Ok(data) => reply["data"] = data,
                            Err(e) => reply["error"] = Value::String(e.to_string()),
                        }
                        view.receive(&reply);
                        view.receive(&status(overview.0.len(),overview.1));
                        return;
                    }
                }
                if op.starts_with("vault") {
                    let result = if backup_busy && op=="vaultEnable" {
                        Err("Wait for the database backup to finish.".into())
                    } else if syncing > 0 {
                        Err("Wait for sync to finish.".into())
                    } else {
                        store.secure(&path, &msg)
                    };
                    let reply = match result {
                        Ok(data) => {
                            for (other, view) in &views {
                                if *other != id {
                                    view.receive(&json!({"op":"vaultStatus","security":store.status()}))
                                }
                            }
                            json!({"op":op,"data":data,"security":store.status()})
                        }
                        Err(e) => json!({"op":op,"error":e.to_string(),"security":store.status()}),
                    };
                    views[&id].receive(&reply);
                    if op=="vaultEnable" && reply["error"].is_null(){
                        overview=store.sync_overview().unwrap_or_default();
                        for view in views.values(){view.receive(&status(overview.0.len(),overview.1));}
                    }
                    return;
                }
                if matches!(op, "s3SaveKeys" | "s3ForgetKeys") {
                    let result = (|| -> crate::vault::Result<()> {
                        crate::s3::settings(&msg, store.1.as_ref())?;
                        msg["auth"] = json!(if op == "s3SaveKeys" { "vault" } else { "keys" });
                        Catalog::read(&default_path)?.draft(&path, &msg)?;
                        reschedule=true;
                        Ok(())
                    })();
                    views[&id].receive(&json!({"op":op,"error":result.err().map(|e|e.to_string())}));
                    return;
                }
                if op == "s3Test" {
                    let vault = store.1.clone();
                    let proxy = proxy.clone();
                    std::thread::spawn(move || {
                        let reply = match crate::s3::settings(&msg, vault.as_ref()) {
                            Ok(data) => json!({"op":msg["op"],"data":data}),
                            Err(e) => json!({"op":msg["op"],"error":e.to_string()}),
                        };
                        let _ = proxy.send_event(Message::Reply(id, reply));
                    });
                    return;
                }
                if matches!(op, "s3Sync" | "s3Restore") {
                    let start = (|| -> crate::vault::Result<_> {
                        if syncing > 0 {
                            return Err("Sync already in progress".into());
                        }
                        let mut cfg = crate::s3::config(&msg)?;
                        let restoring = op == "s3Restore";
                        let separate = restoring && store.requires_separate_restore()?;
                        if separate && !database_alert("Restore to a new database?", &format!("After download, all note windows will close and the restored database will open. Your current file will be preserved at:\n\n{}",path.display()), true) {
                            return Err("Restore cancelled.".into());
                        }
                        if !restoring && store.1.is_none() {
                            return Err("Enable encryption before syncing.".into());
                        }
                        let preparing=json!({"op":"s3Progress","data":{"start":true,"stage":"Preparing notes","done":0,"total":0}});
                        for view in views.values(){view.receive(&preparing)}
                        let local = if restoring { crate::s3::Snapshot::default() } else { store.snapshot_for(&cfg)? };
                        if cfg["auth"] == "keys" && !restoring {
                            let mut save = msg.clone();
                            for k in ["password", "recovery", "newPassword"] {
                                save[k] = Value::Null;
                            }
                            save["op"] = json!("s3SaveKeys");
                            crate::s3::settings(&save, store.1.as_ref())?;
                            save["auth"] = json!("vault");
                            Catalog::read(&default_path)?.draft(&path, &save)?;
                            cfg["auth"] = json!("vault");
                            msg["accessKey"] = Value::Null;
                            msg["secretKey"] = Value::Null;
                            views[&id].receive(&json!({"op":"s3Remembered"}));
                        }
                        Ok((cfg, local, separate))
                    })();
                    match start {
                        Err(e) => {
                            let reply=json!({"op":"s3Done","error":e.to_string()});
                            if syncing==0{for view in views.values(){view.receive(&reply)}}else{views[&id].receive(&reply)}
                        }
                        Ok((cfg, local, separate)) => {
                            syncing += 1;
                            let proxy = proxy.clone();
                            let v = store.1.clone();
                            std::thread::spawn(move || {
                                let last_deletions = std::cell::Cell::new(crate::s3::Deletions::default());
                                let report=|stage:&str,done:usize,total:usize,deletions:crate::s3::Deletions|{
                                    let step=(total/100).max(1);
                                    let previous = last_deletions.replace(deletions);
                                    let first_deletion = (previous.sent == 0 && deletions.sent > 0)
                                        || (previous.received == 0 && deletions.received > 0);
                                    if first_deletion || done%step==0 || done==total {
                                        let _=proxy.send_event(Message::SyncProgress(json!({"op":"s3Progress","data":{"stage":stage,"done":done,"total":total,"deletionsSent":deletions.sent,"deletionsReceived":deletions.received}})));
                                    }
                                };
                                let log = |action: &str, id: &str, title: &str| {
                                    let title: String = title.chars().take(160).collect();
                                    let _ = proxy.send_event(Message::SyncLog(json!({
                                        "op":"s3Log","data":{"action":action,"id":id,"title":title}
                                    })));
                                };
                                let result=crate::s3::run(cfg.clone(),local,v,&msg,&report,&log).map_err(|e|e.to_string());
                                let _ = proxy.send_event(Message::S3Done(separate, cfg, result));
                            });
                        }
                    }
                    return;
                }
                if op == "sync"
                    && (store.1.is_some() || crate::vault::encrypted(&path).unwrap_or(true) || syncing > 0)
                {
                    views[&id].receive(&json!({"op":op,"error":"Legacy sync unavailable."}));
                    return;
                }
                #[cfg(windows)]
                if op == "fileMenu" {
                    let action = match msg["action"].as_str() {
                        Some("open") => DatabaseAction::Open,
                        Some("default") => DatabaseAction::Default,
                        _ => return,
                    };
                    let _ = proxy.send_event(Message::Database(action));
                    return;
                }
                if op == "readAttachments" {
                    use base64::{Engine, engine::general_purpose::STANDARD};
                    use std::io::Read;
                    let Some(paths) = attachment_files.remove(&id) else { return };
                    let Some(view) = views.get(&id) else { return };
                    let mut remaining = 32 * 1024 * 1024;
                    let files: Option<Vec<_>> = paths.iter().map(|path| {
                        if !path.is_file() { return None; }
                        let mut bytes = Vec::new();
                        std::fs::File::open(path).ok()?.take(remaining + 1)
                            .read_to_end(&mut bytes).ok()?;
                        remaining = remaining.checked_sub(bytes.len() as u64)?;
                        let ext = path.extension()?.to_str()?.to_ascii_lowercase();
                        let data = match ext.as_str() {
                            "pdf" | "txt" => format!("data:application/octet-stream;base64,{}", STANDARD.encode(bytes)),
                            _ => super::import_images::image_data(&bytes)?,
                        };
                        Some(json!({"name":path.file_name()?.to_string_lossy(), "data":data}))
                    }).collect();
                    let _ = view.web.evaluate_script(&format!("window.insertAttachments?.({})", json!(files)));
                    return;
                }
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
                if op == "activateWindow" {
                    if let Ok(key) = serde_json::from_value::<Option<String>>(msg["key"].take()) {
                        if let Some(view) = views.values().find(|v| v.note == key) {
                            view.reveal();
                        }
                    }
                    return;
                }
                if op == "searchTag" {
                    let Some(tag) = msg["tag"].as_str() else { return };
                    let script = format!("window.searchByTag?.({})", json!(tag));
                    if let Some(main) = views.values().find(|v| v.note.is_none()) {
                        main.reveal();
                        let _ = main.web.evaluate_script(&script);
                    } else {
                        let title = catalog.as_ref().map(|c| c.title(&path)).unwrap_or_else(|| "Nevernote".into());
                        match View::create(palette, &memory, target, proxy.clone(), None, &title) {
                            Ok(main) => {
                                tag_on_load = Some((main.window.id(), script));
                                views.insert(main.window.id(), main);
                            }
                            Err(e) => { database_alert("Cannot open window", &e, false); }
                        }
                    }
                    return;
                }
                if op == "openNote" {
                    if pending.is_some() { return; }
                    let Some(key) = msg["id"].as_str() else {
                        return;
                    };
                    if let Some(view) = views.values().find(|v| v.note.as_deref() == Some(key)) {
                        view.reveal();
                        return;
                    }
                    match View::create(
                        palette,
                        &memory,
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
                        preferences(&msg, &settings_path).map_err(Into::into)
                    }
                    "load" | "sync" | "save" | "search" | "noteIndex" => store.handle(&msg, &path),
                    _ => return,
                };
                match result {
                    Ok(data) => (
                        id,
                        json!({"op":op,"data":data}),
                        if op == "save" {
                            reverted = msg["reverted"] == true;
                            msg["notes"].take()
                        } else {
                            Value::Null
                        },
                    ),
                    Err(error) => (id, json!({"op":op,"error":error.to_string()}), Value::Null),
                }
            }
            Event::UserEvent(Message::Reply(id, reply)) => {
                if !views.contains_key(&id) {return;}
                (id, reply, Value::Null)
            },
            _ => return,
        };
        if let Some(view) = views.get(&id) {
            view.receive(&reply);
            if reply["op"] == "load" && reply["error"].is_null()
                && tag_on_load.as_ref().is_some_and(|(window, _)| *window == id)
            {
                if let Some((_, script)) = tag_on_load.take() {
                    let _ = view.web.evaluate_script(&script);
                }
            }
            if new_note_on_load == Some(id) && reply["op"] == "load" {
                new_note_on_load = None;
                if reply["error"].is_null() {
                    let _ = view.web.evaluate_script("window.createNote?.()");
                }
            }
        }
        if reply["error"].is_null() {
            let previous_pending=overview.0.len();
            match reply["op"].as_str() {
                Some("load") => {
                    overview=store.sync_overview().unwrap_or_default();
                    if backup_tick.is_none(){backup_tick=Some(Instant::now()+Duration::from_secs(5));}
                },
                Some("save") if store.1.is_some() => {
                    if let Some(map) = changes.as_object() {
                        for key in map.keys() {
                            if reverted && store.matches_sync_base(key).unwrap_or(false) {
                                overview.0.remove(key);
                            } else {
                                overview.0.insert(key.clone());
                            }
                        }
                    }
                }
                _=>{}
            }
            if reply["op"]=="load" || previous_pending!=overview.0.len() {
                for view in views.values(){view.receive(&status(overview.0.len(),overview.1));}
            }
        }
        if reply["op"] == "setPreferences" && reply["data"].is_object() {
            let next = Palette::from_settings(&reply["data"]);
            if palette != next {
                palette = next;
                for view in views.values() {
                    palette.apply(&view.window);
                }
            }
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
            Some("sync") => &reply["data"],
            _ => return,
        };
        if !updates.is_object() {
            return;
        }
        views.retain(|key, view| {
            if !view.update_note_window(updates) {
                return false;
            }
            if *key != id {
                let _ = view
                    .web
                    .evaluate_script(&format!("window.noteChanges?.({updates})"));
            }
            true
        });
        refresh_window_list(&views);
        if views.is_empty() {
            *flow = ControlFlow::Exit;
        }
    })
}

// Leave the target unset so AppKit routes each action to the focused WebKit field.
#[cfg(target_os = "macos")]
fn install_menu(
    proxy: tao::event_loop::EventLoopProxy<Message>,
) -> editor_menu::EditorMenu {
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
    let target = MenuTarget::alloc(mtm).set_ivars(MenuState { proxy, ready: std::cell::Cell::new(false) });
    // SAFETY: MenuTarget inherits NSObject's designated initializer.
    let target: objc2::rc::Retained<MenuTarget> = unsafe { objc2::msg_send![super(target), init] };
    let about = add(&app_menu, "About Nevernote", sel!(showAbout:), "");
    app_menu.addItem(&NSMenuItem::separatorItem(mtm));
    let settings = add(&app_menu, "Settings…", sel!(openSettings:), ",");
    // The event loop retains the target for the lifetime of the menu.
    let new_note = add(&file, "New Note", sel!(newNote:), "n");
    file.addItem(&NSMenuItem::separatorItem(mtm));
    let open = add(&file, "Open Database…", sel!(openDatabase:), "o");
    let default_db = add(&file, "Open Default Database", sel!(defaultDatabase:), "");
    unsafe {
        new_note.setTarget(Some(&target));
        open.setTarget(Some(&target));
        default_db.setTarget(Some(&target));
    }
    file.addItem(&NSMenuItem::separatorItem(mtm));
    add(&file, "Close Window", sel!(performClose:), "w");
    file.addItem(&NSMenuItem::separatorItem(mtm));
    let import = add(&file, "Import…", sel!(importMarkdown:), "i");
    let export = add(&file, "Export…", sel!(exportMarkdown:), "e");
    file.addItem(&NSMenuItem::separatorItem(mtm));
    let backup = add(&file, "Backup…", sel!(openBackup:), "");
    export.setKeyEquivalentModifierMask(Flags::Command | Flags::Shift);
    import.setKeyEquivalentModifierMask(Flags::Command | Flags::Shift);
    unsafe {
        about.setTarget(Some(&target));
        settings.setTarget(Some(&target));
        import.setTarget(Some(&target));
        backup.setTarget(Some(&target));
        export.setTarget(Some(&target));
    }
    for item in [&settings, &new_note, &import, &export, &backup] {
        item.setTag(REQUIRES_WORKSPACE);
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
    let editor = editor_menu::EditorMenu::install(&bar, target, mtm);
    // AppKit tracks titles, the active window and minimized windows automatically.
    let windows = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str("Windows"));
    let heading = NSMenuItem::new(mtm);
    heading.setSubmenu(Some(&windows));
    bar.insertItem_atIndex(&heading, bar.numberOfItems() - 1); // before Help
    add(&windows, "Minimize", sel!(performMiniaturize:), "m");
    add(&windows, "Zoom", sel!(performZoom:), "");
    windows.addItem(&NSMenuItem::separatorItem(mtm));
    add(&windows, "Bring All to Front", sel!(arrangeInFront:), "");
    app.setMainMenu(Some(&bar));
    app.setWindowsMenu(Some(&windows));
    editor
}

#[cfg(target_os = "macos")]
const REQUIRES_WORKSPACE: isize = -1;

#[cfg(target_os = "macos")]
struct MenuState {
    proxy: tao::event_loop::EventLoopProxy<Message>,
    ready: std::cell::Cell<bool>,
}

#[cfg(target_os = "macos")]
objc2::define_class!(
 #[unsafe(super(objc2::runtime::NSObject))]
 #[name="NevernoteMenuTarget"]
 #[thread_kind=objc2::MainThreadOnly]
 #[ivars=MenuState]
 struct MenuTarget;
 impl MenuTarget{
    #[unsafe(method(validateMenuItem:))]
    fn validate_menu_item(&self, item: &objc2_app_kit::NSMenuItem) -> bool {
      use objc2::DefinedClass;
      item.tag() != REQUIRES_WORKSPACE || self.ivars().ready.get()
    }
    #[unsafe(method(editorAction:))]
    fn editor_action(&self, sender: &objc2_app_kit::NSMenuItem) {
      use objc2::DefinedClass;
      let _ = self.ivars().proxy.send_event(Message::EditorCommand(sender.tag() as usize));
    }
    #[unsafe(method(newNote:))]
    fn new_note(&self,_sender:&objc2::runtime::AnyObject){
      use objc2::DefinedClass;
      let _=self.ivars().proxy.send_event(Message::NewNote);
    }
    #[unsafe(method(defaultDatabase:))]
    fn default_database(&self,_sender:&objc2::runtime::AnyObject){
      use objc2::DefinedClass;
      let _=self.ivars().proxy.send_event(Message::Database(DatabaseAction::Default));
    }
    #[unsafe(method(openDatabase:))]
    fn open_database(&self,_sender:&objc2::runtime::AnyObject){
      use objc2::DefinedClass;
      let _=self.ivars().proxy.send_event(Message::Database(DatabaseAction::Open));
    }
    #[unsafe(method(exportMarkdown:))]
    fn export_markdown(&self,_sender:&objc2::runtime::AnyObject){
      use objc2::DefinedClass;
      let _=self.ivars().proxy.send_event(Message::ExportMarkdown);
    }
    #[unsafe(method(importMarkdown:))]
    fn import_markdown(&self,_sender:&objc2::runtime::AnyObject){
      use objc2::DefinedClass;
      let _=self.ivars().proxy.send_event(Message::ImportMarkdown);
    }
    #[unsafe(method(openBackup:))]
    fn open_backup(&self,_sender:&objc2::runtime::AnyObject){
      use objc2::DefinedClass;
      let _=self.ivars().proxy.send_event(Message::Backup);
    }
    #[unsafe(method(showAbout:))]
    fn show_about(&self,_sender:&objc2::runtime::AnyObject){
      use objc2::DefinedClass;
      let _ = self.ivars().proxy.send_event(Message::About);
    }
    #[unsafe(method(openSettings:))]
    fn open_settings(&self,_sender:&objc2::runtime::AnyObject){
      use objc2::DefinedClass;
      let _=self.ivars().proxy.send_event(Message::Settings);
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

fn build_time() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let exe = std::env::current_exe().ok()?;
        let file = exe.parent()?.parent()?.join("Resources/BuildTime.txt");
        std::fs::read_to_string(file).ok().map(|s| s.trim().to_owned())
    }
    #[cfg(not(target_os = "macos"))]
    { None }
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
}

#[cfg(target_os = "macos")]
#[allow(deprecated)]
fn database_path(action: DatabaseAction, default: &std::path::Path) -> Option<PathBuf> {
    use objc2_app_kit::{NSModalResponseOK, NSOpenPanel};
    use objc2_foundation::{MainThreadMarker, NSArray, NSString};
    let mtm = MainThreadMarker::new()?;
    let types =
        NSArray::from_retained_slice(&["db", "sqlite", "sqlite3", "nnbak"].map(NSString::from_str));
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
    };
    Some(PathBuf::from(url.path()?.to_string()))
}

#[cfg(target_os = "macos")]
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

#[cfg(windows)]
fn database_path(action: DatabaseAction, default: &std::path::Path) -> Option<PathBuf> {
    let dialog = rfd::FileDialog::new();
    match action {
        DatabaseAction::Default => Some(default.to_owned()),
        DatabaseAction::Open => dialog
            .add_filter("Nevernote", &["db", "sqlite", "sqlite3", "nnbak"])
            .pick_file(),
    }
}

#[cfg(windows)]
fn database_alert(title: &str, detail: &str, confirm: bool) -> bool {
    use rfd::{MessageButtons, MessageDialog, MessageDialogResult};
    let buttons = if confirm {
        MessageButtons::OkCancel
    } else {
        MessageButtons::Ok
    };
    MessageDialog::new()
        .set_title(title)
        .set_description(detail)
        .set_buttons(buttons)
        .show()
        == MessageDialogResult::Ok
}

fn save_attachment(msg: &Value) -> Result<(), Box<dyn std::error::Error>> {
    use base64::{Engine, engine::general_purpose::STANDARD};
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
    #[cfg(windows)]
    let Some(path) = rfd::FileDialog::new().set_file_name(name).save_file() else {
        return Ok(());
    };
    #[cfg(target_os = "macos")]
    let path = {
        use objc2_app_kit::{NSModalResponseOK, NSSavePanel};
        use objc2_foundation::{MainThreadMarker, NSString};
        let panel = NSSavePanel::savePanel(MainThreadMarker::new().unwrap());
        panel.setNameFieldStringValue(&NSString::from_str(name));
        let prompt = if name == "Diagram.svg" { "Export diagram to a new SVG file" } else { "Save attachment to a new file" };
        panel.setMessage(Some(&NSString::from_str(prompt)));
        if panel.runModal() != NSModalResponseOK {
            return Ok(());
        }
        PathBuf::from(
            panel
                .URL()
                .and_then(|url| url.path())
                .ok_or("Invalid destination")?
                .to_string(),
        )
    };
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or("Invalid folder")?)?;
    tmp.write_all(&bytes)?;
    tmp.persist_noclobber(path)?;
    Ok(())
}

#[test]
fn automatic_sync_settings() {
    let mut settings = json!({"interval":"5","auth":"profile","profile":"default","region":"us-east-1","s3Path":"s3://my-bucket/notes"});
    let last = crate::s3::config(&settings).unwrap();
    let (delay, request) = auto_plan(&settings, &last).unwrap();
    assert_eq!(delay.as_secs(), 300);
    assert_eq!(request["op"], "s3Sync");
    assert!(auto_plan(&settings, &Value::Null).is_none());
    for off in ["0", "invalid", "999999"] {
        settings["interval"] = json!(off);
        assert!(auto_plan(&settings, &last).is_none());
    }
    settings["interval"] = json!("1");
    settings["s3Path"] = json!("s3://my-bucket/other");
    assert!(auto_plan(&settings, &last).is_none());
    settings["auth"] = json!("vault");
    let aws = crate::s3::config(&settings).unwrap();
    assert!(auto_plan(&settings, &aws).is_some());
    settings["provider"] = json!("r2");
    settings["accountId"] = json!("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    settings["s3Path"] = json!("r2://my-bucket/other");
    assert!(auto_plan(&settings, &aws).is_none());
    let r2 = crate::s3::config(&settings).unwrap();
    assert!(auto_plan(&settings, &r2).is_some());
    settings["accountId"] = json!("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    assert!(auto_plan(&settings, &r2).is_none());
}
