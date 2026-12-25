#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>
#import <QuartzCore/QuartzCore.h>

// The library handle, popovers and dialogs belong to the underlying page.
// Punch out their bounds and let AppKit send their clicks to the host.
@interface DocumentView : WKWebView
@property(nonatomic) BOOL blocked;
@property(nonatomic) BOOL dimmed;
@property(nonatomic) BOOL revealed;
@property(nonatomic) BOOL pendingFocus;
@property(nonatomic, strong) CAShapeLayer *cutouts;
@end

@implementation DocumentView
- (CGFloat)targetAlpha {
    if (!self.revealed) return 0;
    return self.dimmed ? 0.35 : 1.0;
}
- (NSView *)hitTest:(NSPoint)point {
    if (!self.revealed || self.blocked) return nil;
    NSPoint p = [self convertPoint:point fromView:self.superview];
    if (self.cutouts && !CGPathContainsPoint(self.cutouts.path, NULL, p, true)) return nil;
    return [super hitTest:point];
}
- (void)layoutBox:(NSArray *)box {
    NSRect rect = NSMakeRect([box[0] doubleValue], [box[1] doubleValue],
                             [box[2] doubleValue], [box[3] doubleValue]);
    if (!self.superview.isFlipped) rect.origin.y = NSHeight(self.superview.bounds) - NSMaxY(rect);
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    self.frame = rect;
    self.hidden = NSIsEmptyRect(rect);
    self.blocked = [box[4] boolValue];
    self.dimmed = [box[5] boolValue];
    self.alphaValue = [self targetAlpha];
    if (self.blocked) self.pendingFocus = NO;
    if ((self.blocked || !self.revealed) && self.window.firstResponder == self)
        [self.window makeFirstResponder:self.superview];
    CGMutablePathRef path = CGPathCreateMutable();
    CGPathAddRect(path, NULL, self.bounds);
    for (NSUInteger i = 6; i + 3 < box.count; i += 4) {
        CGRect hole = CGRectMake([box[i] doubleValue], [box[i+1] doubleValue],
                                 [box[i+2] doubleValue], [box[i+3] doubleValue]);
        if (!self.isFlipped) hole.origin.y = NSHeight(self.bounds) - NSMaxY(hole);
        CGPathAddRect(path, NULL, hole);
    }
    CAShapeLayer *mask = [CAShapeLayer layer];
    mask.frame = self.bounds;
    mask.fillRule = kCAFillRuleEvenOdd;
    mask.path = path;
    CGPathRelease(path);
    self.cutouts = mask;
    self.layer.mask = mask;
    [CATransaction commit];
}
- (void)revealAnimated:(BOOL)animated {
    if (self.revealed) return;
    self.revealed = YES;
    CGFloat target = [self targetAlpha];
    BOOL reduceMotion = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
    if (!animated || reduceMotion || self.hidden) {
        self.alphaValue = target;
    } else {
        [NSAnimationContext runAnimationGroup:^(NSAnimationContext *ctx) {
            ctx.duration = 0.16;
            ctx.timingFunction = [CAMediaTimingFunction functionWithControlPoints:0.22f :1.0f :0.36f :1.0f];
            self.animator.alphaValue = target;
        } completionHandler:nil];
    }
    if (self.pendingFocus && !self.hidden && !self.blocked) {
        self.pendingFocus = NO;
        [self.window makeFirstResponder:self];
    }
}
@end

// Wry tracks scheme tasks on its own WKWebView subclass. Always pass the
// original view to that handler, never the plain WKWebView used for editing.
@interface DocumentBridge : NSObject <WKURLSchemeHandler, WKScriptMessageHandler, WKNavigationDelegate>
@property(nonatomic, weak) WKWebView *host;
@property(nonatomic, weak) DocumentView *editor;
@property(nonatomic, copy) NSString *session;
@property(nonatomic, strong) NSURL *entry;
@property(nonatomic, strong) NSData *lute;
@end

static void deliver(WKWebView *target, NSArray *message) {
    if (!target || ![NSJSONSerialization isValidJSONObject:message]) return;
    NSData *json = [NSJSONSerialization dataWithJSONObject:message options:0 error:nil];
    NSString *args = [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
    [target evaluateJavaScript:[NSString stringWithFormat:@"window.receiveDocumentMessage?.(%@)", args]
             completionHandler:nil];
}

@implementation DocumentBridge
- (void)webView:(WKWebView *)view startURLSchemeTask:(id<WKURLSchemeTask>)task {
    NSURL *url = task.request.URL;
    if (self.lute && [url.host isEqual:self.entry.host] &&
        [url.path isEqual:@"/vditor/dist/js/lute/lute.min.js"]) {
        NSURLResponse *response = [[NSURLResponse alloc] initWithURL:url MIMEType:@"application/javascript"
            expectedContentLength:self.lute.length textEncodingName:@"utf-8"];
        [task didReceiveResponse:response];
        [task didReceiveData:self.lute];
        [task didFinish];
        return;
    }
    WKWebView *host = self.host;
    [[host.configuration urlSchemeHandlerForURLScheme:@"tauri"] webView:host startURLSchemeTask:task];
}
- (void)webView:(WKWebView *)view stopURLSchemeTask:(id<WKURLSchemeTask>)task {
    WKWebView *host = self.host;
    [[host.configuration urlSchemeHandlerForURLScheme:@"tauri"] webView:host stopURLSchemeTask:task];
}
- (void)webView:(WKWebView *)view decidePolicyForNavigationAction:(WKNavigationAction *)action
 decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    BOOL allowed = action.targetFrame.isMainFrame ? [action.request.URL isEqual:self.entry]
        : [action.request.URL.absoluteString isEqual:@"about:blank"];
    decide(allowed ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    if (message.webView == self.editor && message.frameInfo.isMainFrame &&
        [message.body isKindOfClass:NSArray.class]) {
        deliver(self.host, @[self.session, message.body]);
    }
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)view {
    deliver(self.host, @[self.session, @[@"failed"]]);
}
- (void)webView:(WKWebView *)view didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    deliver(self.host, @[self.session, @[@"failed"]]);
}
- (void)close {
    WKWebView *editor = self.editor;
    editor.navigationDelegate = nil;
    [editor.configuration.userContentController removeScriptMessageHandlerForName:@"documentEditor"];
    [editor stopLoading];
    [editor removeFromSuperview];
    self.editor = nil;
}
@end

static char bridgeKey;
void almanac_editor(void *rawView, const unsigned char *data, size_t length,
                    const unsigned char *lute, size_t luteLength) {
    WKWebView *host = (__bridge WKWebView *)rawView;
    NSArray *message = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:data length:length]
                                                     options:0 error:nil];
    if (![message isKindOfClass:NSArray.class] || message.count != 3 ||
        ![message[0] isKindOfClass:NSString.class] || ![message[1] isKindOfClass:NSString.class]) return;
    NSString *session = message[0], *command = message[1];
    DocumentBridge *bridge = objc_getAssociatedObject(host, &bridgeKey);
    if ([command isEqual:@"open"]) {
        [bridge close];
        bridge = [DocumentBridge new];
        bridge.host = host;
        // Immutable process-lifetime buffer owned by Rust.
        if (luteLength) bridge.lute = [NSData dataWithBytesNoCopy:(void *)lute length:luteLength freeWhenDone:NO];
        bridge.session = session;
        bridge.entry = [NSURL URLWithString:@"/editor.html" relativeToURL:host.URL].absoluteURL;
        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
        if ([host.configuration urlSchemeHandlerForURLScheme:@"tauri"])
            [config setURLSchemeHandler:bridge forURLScheme:@"tauri"];
        [config.userContentController addScriptMessageHandler:bridge name:@"documentEditor"];
        DocumentView *editor = [[DocumentView alloc] initWithFrame:NSZeroRect configuration:config];
        [editor setValue:@NO forKey:@"drawsBackground"];
        editor.wantsLayer = YES;
        editor.alphaValue = 0;
        editor.revealed = NO;
        bridge.editor = editor;
        editor.navigationDelegate = bridge;
        editor.hidden = YES;
        [host addSubview:editor];
        objc_setAssociatedObject(host, &bridgeKey, bridge, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        [editor loadRequest:[NSURLRequest requestWithURL:bridge.entry]];
        return;
    }
    if (![session isEqual:bridge.session]) return;
    DocumentView *editor = bridge.editor;
    if ([command isEqual:@"close"]) {
        [bridge close];
        objc_setAssociatedObject(host, &bridgeKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    } else if ([command isEqual:@"layout"]) {
        NSArray *box = message[2];
        if (![box isKindOfClass:NSArray.class] || box.count < 6) return;
        for (id n in box) if (![n isKindOfClass:NSNumber.class]) return;
        [editor layoutBox:box];
    } else if ([command isEqual:@"reveal"]) {
        BOOL animated = ![message[2] isKindOfClass:NSNumber.class] || [message[2] boolValue];
        [editor revealAnimated:animated];
    } else if ([command isEqual:@"send"] && [message[2] isKindOfClass:NSArray.class]) {
        if ([[message[2] firstObject] isEqual:@"focus"]) {
            if (!editor.hidden && !editor.blocked && editor.revealed) {
                [host.window makeFirstResponder:editor];
            } else if (!editor.blocked) {
                editor.pendingFocus = YES;
            }
        }
        deliver(editor, message[2]);
    }
}
