package tech.hushlink.app;

import android.Manifest;
import android.net.Uri;
import android.os.Message;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.util.PermissionHelper;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

public class HushLinkWebChromeClient extends BridgeWebChromeClient {

    private final Bridge bridge;

    public HushLinkWebChromeClient(Bridge bridge) {
        super(bridge);
        this.bridge = bridge;
    }

    @Override
    public void onPermissionRequest(final PermissionRequest request) {
        List<String> permissionList = new ArrayList<>();

        if (Arrays.asList(request.getResources()).contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) {
            permissionList.add(Manifest.permission.CAMERA);
        }
        if (Arrays.asList(request.getResources()).contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) {
            permissionList.add(Manifest.permission.RECORD_AUDIO);
        }

        if (permissionList.isEmpty()) {
            request.grant(request.getResources());
            return;
        }

        String[] permissions = permissionList.toArray(new String[0]);
        if (PermissionHelper.hasPermissions(bridge.getContext(), permissions)) {
            request.grant(request.getResources());
            return;
        }

        request.deny();
    }

    @Override
    public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
        boolean granted =
            PermissionHelper.hasPermissions(bridge.getContext(), new String[] { Manifest.permission.ACCESS_FINE_LOCATION }) ||
            PermissionHelper.hasPermissions(bridge.getContext(), new String[] { Manifest.permission.ACCESS_COARSE_LOCATION });

        callback.invoke(origin, granted, false);
    }

    @Override
    public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
        final WebView popupView = new WebView(view.getContext());
        popupView.setWebViewClient(new WebViewClient() {
            private boolean routePopupUrl(Uri url) {
                popupView.stopLoading();
                popupView.destroy();

                if (url == null) {
                    return true;
                }

                if (bridge.launchIntent(url)) {
                    return true;
                }

                view.post(() -> view.loadUrl(url.toString()));
                return true;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView popup, WebResourceRequest request) {
                return routePopupUrl(request != null ? request.getUrl() : null);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView popup, String url) {
                return routePopupUrl(url != null ? Uri.parse(url) : null);
            }
        });

        WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
        transport.setWebView(popupView);
        resultMsg.sendToTarget();
        return true;
    }
}
