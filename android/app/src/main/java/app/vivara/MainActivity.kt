package app.vivara

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import app.vivara.ui.VivaraTheme
import app.vivara.ui.screens.GiftScreen
import app.vivara.ui.screens.HomeScreen
import app.vivara.ui.screens.MemoryScreen
import app.vivara.ui.screens.MyQrScreen
import app.vivara.ui.screens.RequestsScreen
import app.vivara.ui.screens.ScanFriendScreen
import app.vivara.ui.screens.ScanGiftScreen
import app.vivara.ui.screens.SettingsScreen
import app.vivara.ui.screens.ShareScreen
import app.vivara.ui.screens.SignInScreen

private object Routes {
    const val SIGN_IN = "signin"
    const val HOME = "home"
    const val SCAN_GIFT = "scan_gift"
    const val SCAN_FRIEND = "scan_friend"
    const val GIFT = "gift/{code}"
    const val MEMORY = "memory/{id}"
    const val SHARE = "share/{id}"
    const val REQUESTS = "requests/{id}"
    const val MY_QR = "my_qr"
    const val SETTINGS = "settings"

    fun gift(code: String) = "gift/$code"
    fun memory(id: Long) = "memory/$id"
    fun share(id: Long) = "share/$id"
    fun requests(id: Long) = "requests/$id"
}

private const val SCANNED_CID = "scanned_cid"

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = application as VivaraApp
        setContent {
            VivaraTheme {
                val nav = rememberNavController()
                VivaraNavHost(nav, app)
            }
        }
    }
}

@androidx.compose.runtime.Composable
private fun VivaraNavHost(nav: NavHostController, app: VivaraApp) {
    val api = app.api
    val store = app.store

    fun toSignIn() {
        nav.navigate(Routes.SIGN_IN) { popUpTo(0) { inclusive = true } }
    }

    NavHost(navController = nav, startDestination = if (store.isSignedIn) Routes.HOME else Routes.SIGN_IN) {
        composable(Routes.SIGN_IN) {
            SignInScreen(api, store, onSignedIn = {
                nav.navigate(Routes.HOME) { popUpTo(Routes.SIGN_IN) { inclusive = true } }
            })
        }
        composable(Routes.HOME) {
            HomeScreen(
                api = api,
                store = store,
                onScan = { nav.navigate(Routes.SCAN_GIFT) },
                onOpenMemory = { id -> nav.navigate(Routes.memory(id)) },
                onMyQr = { nav.navigate(Routes.MY_QR) },
                onSettings = { nav.navigate(Routes.SETTINGS) },
                onSignedOut = ::toSignIn,
            )
        }
        composable(Routes.SCAN_GIFT) {
            ScanGiftScreen(
                onBack = { nav.popBackStack() },
                onGiftCode = { code ->
                    nav.navigate(Routes.gift(code)) { popUpTo(Routes.SCAN_GIFT) { inclusive = true } }
                },
            )
        }
        composable(Routes.GIFT, arguments = listOf(navArgument("code") { type = NavType.StringType })) { entry ->
            GiftScreen(
                api = api,
                code = entry.arguments?.getString("code").orEmpty(),
                onBack = { nav.popBackStack() },
                onOpenMemory = { id ->
                    nav.navigate(Routes.memory(id)) { popUpTo(Routes.GIFT) { inclusive = true } }
                },
            )
        }
        composable(Routes.MEMORY, arguments = listOf(navArgument("id") { type = NavType.LongType })) { entry ->
            val id = entry.arguments?.getLong("id") ?: 0L
            MemoryScreen(
                api = api,
                memoryId = id,
                onBack = { nav.popBackStack() },
                onShare = { nav.navigate(Routes.share(id)) },
                onRequests = { nav.navigate(Routes.requests(id)) },
            )
        }
        composable(Routes.SHARE, arguments = listOf(navArgument("id") { type = NavType.LongType })) { entry ->
            val id = entry.arguments?.getLong("id") ?: 0L
            val scannedCid by entry.savedStateHandle.getStateFlow(SCANNED_CID, "").collectAsState()
            ShareScreen(
                api = api,
                memoryId = id,
                scannedCid = scannedCid,
                onScannedCidUsed = { entry.savedStateHandle[SCANNED_CID] = "" },
                onScanFriend = { nav.navigate(Routes.SCAN_FRIEND) },
                onBack = { nav.popBackStack() },
            )
        }
        composable(Routes.SCAN_FRIEND) {
            ScanFriendScreen(
                onBack = { nav.popBackStack() },
                onCid = { cid ->
                    nav.previousBackStackEntry?.savedStateHandle?.set(SCANNED_CID, cid)
                    nav.popBackStack()
                },
            )
        }
        composable(Routes.REQUESTS, arguments = listOf(navArgument("id") { type = NavType.LongType })) { entry ->
            RequestsScreen(api = api, memoryId = entry.arguments?.getLong("id") ?: 0L, onBack = { nav.popBackStack() })
        }
        composable(Routes.MY_QR) {
            MyQrScreen(api = api, store = store, onBack = { nav.popBackStack() })
        }
        composable(Routes.SETTINGS) {
            SettingsScreen(api = api, store = store, onBack = { nav.popBackStack() }, onSignedOut = ::toSignIn)
        }
    }
}
