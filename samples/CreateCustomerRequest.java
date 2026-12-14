
package com.acme.dto;

import jakarta.validation.constraints.*;
import java.math.BigDecimal;
import java.time.*;
import java.util.*;

@Data
@Builder
@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy.class)
public class CreateCustomerRequest extends BaseRequest {
    private static final long serialVersionUID = 1L;

    @NotBlank
    @Size(min = 3, max = 60)
    private String fullName;

    @Email @NotNull
    private String email; // primary e-mail

    @Pattern(regexp = "^\\d{5}-\\d{3}$")
    private String zipCode;

    @CPF
    private String cpf;

    @Min(18) @Max(99)
    private int age;

    @DecimalMin(value = "0.0", inclusive = false)
    @Digits(integer = 6, fraction = 2)
    private BigDecimal monthlyIncome;

    @Past
    @JsonFormat(pattern = "dd/MM/yyyy")
    private LocalDate birthDate;

    private LocalDateTime createdAt;
    private UUID externalId;
    private Status status;
    private List<@Valid AddressDto> addresses = new ArrayList<>();
    private Map<String, Integer> scores;
    @JsonProperty("is_vip") private Boolean vip;
    @JsonIgnore private String internalNote;
    @Schema(example = "42") private Long loyaltyPoints;
    private Optional<String> nickname;

    public String getFullName() { return fullName; }

    public enum Status { ACTIVE, BLOCKED, PENDING_REVIEW }

    @Data
    public static class AddressDto {
        @NotBlank private String street;
        private String city;
        private String state;
    }
}
