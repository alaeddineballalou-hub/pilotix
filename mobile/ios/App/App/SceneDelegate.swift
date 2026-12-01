import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = PilotixRootViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

/// Pilotix's pages sit between the top bar (clock, notch) and the home bar, on navy, with light icons in the top bar:
/// the iPhone twin of Android's `MainActivity.keepPagesBetweenTheBars()`. The website uses `viewport-fit=cover` and no
/// safe-area padding of its own, so its pages are kept out of those areas here (inside, their safe-area values are 0).
/// Capacitor's own screen (`CAPBridgeViewController`, whose view is the web view) is placed inside the safe area.
final class PilotixRootViewController: UIViewController {
    static let navy = UIColor(red: 0x1B / 255.0, green: 0x2A / 255.0, blue: 0x47 / 255.0, alpha: 1)
    private let bridge = CAPBridgeViewController()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Self.navy
        addChild(bridge)
        let pages = bridge.view!
        pages.backgroundColor = Self.navy
        pages.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(pages)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            pages.topAnchor.constraint(equalTo: safe.topAnchor),
            pages.bottomAnchor.constraint(equalTo: safe.bottomAnchor),
            pages.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            pages.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
        ])
        bridge.didMove(toParent: self)
        if let web = bridge.webView {
            web.isOpaque = false
            web.backgroundColor = Self.navy
            web.scrollView.backgroundColor = Self.navy
            web.scrollView.contentInsetAdjustmentBehavior = .never
        }
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
    override var childForStatusBarStyle: UIViewController? { nil }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .portrait }
}
