
data class SignupRequest(
    @field:NotBlank @field:Size(max = 30) val username: String,
    @field:Email val email: String,
    val age: Int? = null,
    @JsonProperty("accept_terms") val acceptTerms: Boolean,
    val roles: List<Role> = emptyList(),
    val address: Address,
)

data class Address(val street: String, val zipCode: String)

enum class Role { ADMIN, USER }
