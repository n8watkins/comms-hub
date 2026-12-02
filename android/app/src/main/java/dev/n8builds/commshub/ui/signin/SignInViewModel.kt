package dev.n8builds.commshub.ui.signin

import android.app.Application
import androidx.annotation.StringRes
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import dev.n8builds.commshub.CommsHubApp
import dev.n8builds.commshub.R
import dev.n8builds.commshub.data.Credentials
import dev.n8builds.commshub.phone.PhoneNumbers
import dev.n8builds.commshub.telnyx.RegistrationStatus
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

sealed interface SignInState {
    data object Editing : SignInState

    /** Field errors, as string resources. */
    data class Invalid(
        @StringRes val usernameError: Int?,
        @StringRes val passwordError: Int?,
        @StringRes val numberError: Int?,
    ) : SignInState

    data object Checking : SignInState

    data class Rejected(val message: String) : SignInState
}

class SignInViewModel(application: Application) : AndroidViewModel(application) {

    private val graph = (application as CommsHubApp).graph

    private val _state = MutableStateFlow<SignInState>(SignInState.Editing)
    val state: StateFlow<SignInState> = _state.asStateFlow()

    enum class Field { Username, Password, Number }

    /** Drops the error shown under a field as soon as the person edits it. */
    fun fieldEdited(field: Field) {
        val current = _state.value as? SignInState.Invalid ?: return
        val updated = when (field) {
            Field.Username -> current.copy(usernameError = null)
            Field.Password -> current.copy(passwordError = null)
            Field.Number -> current.copy(numberError = null)
        }
        _state.value = if (updated.usernameError == null && updated.passwordError == null && updated.numberError == null) {
            SignInState.Editing
        } else {
            updated
        }
    }

    fun signIn(username: String, password: String, number: String) {
        if (_state.value == SignInState.Checking) return
        val e164 = PhoneNumbers.toE164(number)
        val invalid = SignInState.Invalid(
            usernameError = R.string.sign_in_error_username.takeIf { username.isBlank() },
            passwordError = R.string.sign_in_error_password.takeIf { password.isEmpty() },
            numberError = R.string.sign_in_error_number.takeIf { e164 == null },
        )
        if (invalid.usernameError != null || invalid.passwordError != null || invalid.numberError != null) {
            _state.value = invalid
            return
        }
        _state.value = SignInState.Checking
        viewModelScope.launch {
            val result = graph.signIn(Credentials(username.trim(), password, checkNotNull(e164)))
            _state.value = when (result) {
                RegistrationStatus.Connected -> SignInState.Editing
                is RegistrationStatus.Offline -> SignInState.Rejected(result.reason)
                else -> SignInState.Rejected("Could not connect to Telnyx")
            }
        }
    }
}
