use super::MenuTarget;
use objc2::{MainThreadOnly, rc::Retained, sel};
use objc2_app_kit::{NSEventModifierFlags as Flags, NSMenu, NSMenuItem};
use objc2_foundation::{MainThreadMarker, NSString};
use serde_json::Value;

pub(super) struct EditorMenu {
    // AppKit menu items hold a non-retaining reference to their target.
    target: Retained<MenuTarget>,
    items: Vec<(Retained<NSMenuItem>, String, bool)>,
}

impl EditorMenu {
    pub(super) fn install(
        bar: &NSMenu,
        target: Retained<MenuTarget>,
        mtm: MainThreadMarker,
    ) -> Self {
        let mut menu = Self {
            target,
            items: Vec::new(),
        };
        let spec: Value = serde_json::from_str(include_str!("editor-menu.json")).unwrap();
        for name in ["Format", "Insert", "View", "Help"] {
            menu.add_group(
                bar,
                name,
                &spec[name],
                matches!(name, "Format" | "Insert"),
                mtm,
            );
        }
        menu.update(&Value::Null);
        menu
    }

    fn add_group(
        &mut self,
        parent: &NSMenu,
        title: &str,
        spec: &Value,
        editing: bool,
        mtm: MainThreadMarker,
    ) {
        let group = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str(title));
        group.setAutoenablesItems(false);
        let heading = NSMenuItem::new(mtm);
        heading.setTitle(&NSString::from_str(title));
        heading.setSubmenu(Some(&group));
        parent.addItem(&heading);
        if title == "Help" {
            objc2_app_kit::NSApplication::sharedApplication(mtm).setHelpMenu(Some(&group));
        }
        for entry in spec.as_array().unwrap() {
            if entry.is_null() {
                group.addItem(&NSMenuItem::separatorItem(mtm));
                continue;
            }
            let (command, label) = if let Some(px) = entry.as_u64() {
                (format!("size{px}"), format!("{px} px"))
            } else {
                (
                    entry[0].as_str().unwrap().to_owned(),
                    entry[1].as_str().unwrap().to_owned(),
                )
            };
            if entry[2].is_array() {
                self.add_group(&group, &label, &entry[2], editing, mtm);
                continue;
            }
            let shortcut = entry[2].as_str().unwrap_or("");
            let key = if command == "fullscreen" {
                "f".to_owned()
            } else {
                shortcut.rsplit('+').next().unwrap().to_lowercase()
            };
            let mut flags = Flags::Command;
            if command == "fullscreen" {
                flags |= Flags::Control;
            }
            if shortcut.starts_with("Shift+") {
                flags |= Flags::Shift;
            }
            if shortcut.starts_with("Alt+") {
                flags |= Flags::Option;
            }
            // SAFETY: editorAction: takes one NSMenuItem sender, retained in items.
            let item = unsafe {
                let item = group.addItemWithTitle_action_keyEquivalent(
                    &NSString::from_str(&label),
                    Some(sel!(editorAction:)),
                    &NSString::from_str(&key),
                );
                item.setTarget(Some(&self.target));
                item
            };
            item.setTag(self.items.len() as isize);
            item.setKeyEquivalentModifierMask(flags);
            self.items.push((item, command, editing));
        }
    }

    pub(super) fn command(&self, tag: usize) -> Option<&str> {
        let (item, command, _) = self.items.get(tag)?;
        item.isEnabled().then_some(command.as_str())
    }

    pub(super) fn update(&self, state: &Value) {
        use objc2::DefinedClass;
        self.target.ivars().ready.set(state["ready"] == true);
        for (item, command, editing) in &self.items {
            let enabled = if *editing {
                state["editing"] == true
            } else {
                match command.as_str() {
                    "documentation" => state["help"] == true,
                    "find" => state["note"] == true,
                    "overview" | "search" | "sidebar" => state["main"] == true,
                    _ => state["ready"] == true,
                }
            };
            item.setEnabled(enabled);
            let checked = state["checked"]
                .as_array()
                .is_some_and(|list| list.iter().any(|c| c == command));
            item.setState(checked as isize);
        }
    }
}
