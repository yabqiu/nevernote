// Owned TIS copies stay on the macOS UI thread for the lifetime of the picker.
use std::ffi::c_void;
type Ref = *const c_void;

#[link(name = "Carbon", kind = "framework")]
unsafe extern "C" {
    fn TISCopyCurrentKeyboardInputSource() -> Ref;
    fn TISCopyCurrentASCIICapableKeyboardInputSource() -> Ref;
    fn TISGetInputSourceProperty(source: Ref, key: Ref) -> Ref;
    fn TISSelectInputSource(source: Ref) -> i32;
    static kTISPropertyInputSourceIsASCIICapable: Ref;
    static kTISPropertyInputSourceID: Ref;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRelease(value: Ref);
    fn CFBooleanGetValue(value: Ref) -> u8;
    fn CFEqual(left: Ref, right: Ref) -> u8;
}

struct Source(Ref);
impl Source {
    fn copy(get: unsafe extern "C" fn() -> Ref) -> Option<Self> {
        let source = unsafe { get() };
        (!source.is_null()).then(|| Self(source))
    }
    fn id(&self) -> Ref {
        unsafe { TISGetInputSourceProperty(self.0, kTISPropertyInputSourceID) }
    }
}
impl Drop for Source {
    fn drop(&mut self) {
        unsafe { CFRelease(self.0) }
    }
}

pub struct PickerInput {
    previous: Source,
    temporary: Source,
}
impl PickerInput {
    pub fn begin() -> Option<Self> {
        let previous = Source::copy(TISCopyCurrentKeyboardInputSource)?;
        unsafe {
            let ascii = TISGetInputSourceProperty(previous.0, kTISPropertyInputSourceIsASCIICapable);
            if ascii.is_null() || CFBooleanGetValue(ascii) != 0 {
                return None;
            }
            let temporary = Source::copy(TISCopyCurrentASCIICapableKeyboardInputSource)?;
            if TISSelectInputSource(temporary.0) != 0 {
                return None;
            }
            Some(Self { previous, temporary })
        }
    }
}
impl Drop for PickerInput {
    fn drop(&mut self) {
        // Respect a manual input source change while the menu was open.
        if let Some(current) = Source::copy(TISCopyCurrentKeyboardInputSource) {
            let (now, expected) = (current.id(), self.temporary.id());
            unsafe {
                if !now.is_null() && !expected.is_null() && CFEqual(now, expected) != 0 {
                    TISSelectInputSource(self.previous.0);
                }
            }
        }
    }
}
