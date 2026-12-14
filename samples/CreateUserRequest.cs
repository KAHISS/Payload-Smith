
namespace Api.Dtos;

public class CreateUserRequest
{
    [Required]
    [StringLength(50, MinimumLength = 3)]
    public string FullName { get; set; } = string.Empty;

    [EmailAddress]
    public string Email { get; init; }

    [Range(18, 60)]
    public int Age { get; set; }

    [JsonPropertyName("phone_number")]
    [Phone]
    public string? Phone { get; set; }

    public List<string> Tags { get; set; } = new();
    public DateTime BirthDate { get; set; }
    public Guid Id { get; set; }
    public UserRole Role { get; set; }

    [JsonIgnore]
    public string Hidden { get; set; }

    private string Secret { get; set; }

    public string Display => FullName;
}

public enum UserRole { Admin, Member }

public record AddressDto(string Street, [property: MaxLength(8)] string ZipCode, int Number = 0);

public class UsersController : ControllerBase { public string Foo { get; set; } }
