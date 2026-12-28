// 长按文字时的系统菜单：只留剪切、复制、粘贴，去掉查询、翻译、共享等。编辑时由界面在松手后
// 请它弹出（src/lib/editMenu.ts）。用系统的菜单，粘贴时才不会另外询问是否允许。
//
// 系统每次弹菜单前，会沿着响应链问一遍要不要改。网页视图在链上，所以给它的类补一个
// buildMenuWithBuilder:。哪些文字可以选由样式决定（mobile.css 的 body）。

/// x、y 是网页视图里的位置。
#[tauri::command]
pub fn show_edit_menu(window: tauri::WebviewWindow, x: f64, y: f64) -> Result<(), String> {
    #[cfg(target_os = "ios")]
    return window
        .with_webview(move |_| ios::show(objc2_core_foundation::CGPoint { x, y }))
        .map_err(|e| e.to_string());
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (window, x, y);
        Ok(())
    }
}

#[cfg(target_os = "ios")]
pub mod ios {
    use std::cell::RefCell;

    use block2::RcBlock;
    use objc2::rc::{Allocated, Retained};
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{ffi, msg_send, sel};
    use objc2_core_foundation::CGPoint;
    use objc2_foundation::{NSArray, NSString};

    type Items = NSArray<AnyObject>;

    thread_local! {
        /// 由我们弹出的菜单。只在主线程上用。
        static MENU: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
    }

    /// 在网页视图的这个位置弹出菜单，里面的项由系统按当前选中的内容给出。
    pub fn show(point: CGPoint) {
        let Some(class) = AnyClass::get(c"UIEditMenuConfiguration") else { return };
        MENU.with_borrow(|menu| {
            let Some(menu) = menu else { return };
            unsafe {
                let at: Retained<AnyObject> = msg_send![class, configurationWithIdentifier: None::<&AnyObject>, sourcePoint: point];
                let _: () = msg_send![&**menu, presentEditMenuWithConfiguration: &*at];
            }
        });
    }

    /// `webview` 是 WKWebView，只能在主线程调用一次。
    pub fn prepare(webview: &AnyObject) {
        // 有人在监听它的属性时，系统会换上一个临时的子类；class 返回的才是原来的。
        let class: &AnyClass = unsafe { msg_send![webview, class] };
        let build: unsafe extern "C-unwind" fn(&AnyObject, Sel, &AnyObject) = build;
        unsafe {
            let imp: Imp = std::mem::transmute(build);
            ffi::class_addMethod((class as *const AnyClass).cast_mut(), sel!(buildMenuWithBuilder:), imp, c"v@:@".as_ptr());
        }
        // iOS 16 才有。
        let Some(class) = AnyClass::get(c"UIEditMenuInteraction") else { return };
        unsafe {
            let menu: Allocated<AnyObject> = msg_send![class, alloc];
            let menu: Retained<AnyObject> = msg_send![menu, initWithDelegate: None::<&AnyObject>];
            let _: () = msg_send![webview, addInteraction: &*menu];
            MENU.set(Some(menu));
        }
    }

    unsafe extern "C-unwind" fn build(this: &AnyObject, _: Sel, builder: &AnyObject) {
        let class: &AnyClass = msg_send![this, class];
        if let Some(parent) = class.superclass() {
            let _: () = msg_send![super(this, parent), buildMenuWithBuilder: builder];
        }
        // 只管弹出的菜单，不碰 iPad 外接键盘的菜单栏。
        let Some(system) = AnyClass::get(c"UIMenuSystem") else { return };
        let context: Retained<AnyObject> = msg_send![system, contextSystem];
        let current: Retained<AnyObject> = msg_send![builder, system];
        if !std::ptr::eq(&*context, &*current) {
            return;
        }
        filter(builder, ROOT, |item| {
            responds(item, sel!(identifier)) && {
                let id: Option<Retained<NSString>> = unsafe { msg_send![item, identifier] };
                id.is_some_and(|id| id.to_string() == STANDARD)
            }
        });
        filter(builder, STANDARD, |item| {
            responds(item, sel!(action)) && {
                let action: Option<Sel> = unsafe { msg_send![item, action] };
                action.is_some_and(|a| [sel!(cut:), sel!(copy:), sel!(paste:)].contains(&a))
            }
        });
    }

    /// UIMenuRoot
    const ROOT: &str = "com.apple.menu.root";
    /// UIMenuStandardEdit
    const STANDARD: &str = "com.apple.menu.standard-edit";

    fn responds(item: &AnyObject, method: Sel) -> bool {
        unsafe { msg_send![item, respondsToSelector: method] }
    }

    fn filter(builder: &AnyObject, menu: &str, keep: fn(&AnyObject) -> bool) {
        let children = RcBlock::new(move |items: std::ptr::NonNull<Items>| -> *mut Items {
            let kept: Vec<_> = unsafe { items.as_ref() }.to_vec().into_iter().filter(|item| keep(item)).collect();
            Retained::autorelease_return(NSArray::from_retained_slice(&kept))
        });
        let menu = NSString::from_str(menu);
        unsafe {
            let _: () = msg_send![builder, replaceChildrenOfMenuForIdentifier: &*menu, fromChildrenBlock: &*children];
        }
    }
}
