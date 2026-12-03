package dev.n8builds.commshub.ui.signin

import android.app.Application
import android.content.Context
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import dev.n8builds.commshub.CommsHubApp
import dev.n8builds.commshub.auth.SignInProblem
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

sealed interface SignInState {
    data object Ready : SignInState

    /** Google's account chooser is open, or the server is checking the account. */
    data object Working : SignInState

    data class Problem(val problem: SignInProblem) : SignInState
}

class SignInViewModel(application: Application) : AndroidViewModel(application) {

    private val graph = (application as CommsHubApp).graph

    private val _state = MutableStateFlow<SignInState>(
        graph.signedOutNotice.value?.let(SignInState::Problem) ?: SignInState.Ready,
    )
    val state: StateFlow<SignInState> = _state.asStateFlow()

    init {
        // The phone can be signed out from the Hub while this screen model is alive.
        viewModelScope.launch {
            graph.signedOutNotice.collect { notice ->
                if (notice != null && _state.value != SignInState.Working) _state.value = SignInState.Problem(notice)
            }
        }
    }

    /** [activityContext] is the visible Activity, over which Google's account chooser opens. */
    fun signIn(activityContext: Context) {
        if (_state.value == SignInState.Working) return
        _state.value = SignInState.Working
        viewModelScope.launch {
            val problem = graph.signInWithGoogle(activityContext)
            _state.value = problem?.let(SignInState::Problem) ?: SignInState.Ready
        }
    }
}
