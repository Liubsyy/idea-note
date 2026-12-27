// 点状态栏回到顶部。系统的这个手势只管原生的滚动控件，而应用里滚动的是网页内部的列表和正文。
// 所以在网页后面放一个看不见的滚动控件接住它，再通知界面自己滚回去（src/lib/toTop.ts）。

use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2::{define_class, msg_send, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_core_foundation::{CGPoint, CGSize};
use objc2_foundation::{NSObject, NSObjectProtocol};
use objc2_ui_kit::{
    UIScrollView, UIScrollViewContentInsetAdjustmentBehavior, UIScrollViewDelegate, UIView,
    UIViewAutoresizing,
};
use tauri::{AppHandle, Emitter};

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = AppHandle]
    struct Catcher;

    unsafe impl NSObjectProtocol for Catcher {}

    unsafe impl UIScrollViewDelegate for Catcher {
        #[unsafe(method(scrollViewShouldScrollToTop:))]
        fn should_scroll_to_top(&self, _view: &UIScrollView) -> bool {
            let _ = self.ivars().emit("status-bar-tap", ());
            // 自己不动，留在原处等下一次。
            false
        }
    }
);

/// `webview` 是 WKWebView。只能在主线程调用。
pub fn catch_taps(app: AppHandle, webview: &UIView) {
    let Some(main) = MainThreadMarker::new() else { return };
    // 同时有两个控件响应时，系统就都不理会，所以网页自己的要关掉。
    let own: Retained<UIScrollView> = unsafe { msg_send![webview, scrollView] };
    own.setScrollsToTop(false);

    let Some(parent) = webview.superview() else { return };
    let view = UIScrollView::initWithFrame(UIScrollView::alloc(main), parent.bounds());
    view.setAutoresizingMask(UIViewAutoresizing::FlexibleWidth | UIViewAutoresizing::FlexibleHeight);
    view.setContentInsetAdjustmentBehavior(UIScrollViewContentInsetAdjustmentBehavior::Never);
    view.setScrollsToTop(true);
    // 已经在顶部的控件收不到通知，所以内容要比屏幕高，并且先滚下来一点。
    view.setContentSize(CGSize::new(1.0, 10_000.0));
    view.setContentOffset(CGPoint::new(0.0, 1.0));

    let catcher = Catcher::alloc(main).set_ivars(app);
    let catcher: Retained<Catcher> = unsafe { msg_send![super(catcher), init] };
    // 控件不会留住 delegate；它要和应用活得一样久。
    unsafe { view.setDelegate(Some(ProtocolObject::from_ref(&*catcher))) };
    std::mem::forget(catcher);
    parent.insertSubview_atIndex(&view, 0);
}
